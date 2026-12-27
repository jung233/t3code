package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jung233/t3code/mesh/internal/node"
	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

type peer struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	Code    string    `json:"code"`
	Allowed bool      `json:"allowed"`
	Seen    time.Time `json:"-"`
	Grant string      `json:"-"`
	SessionPrefix string `json:"sessionPrefix,omitempty"`
}

type storedPeer struct {
	Peer peer `json:"peer"`
	Grant string `json:"grant"`
}

const approvalsKey ipn.StateKey = "t3code-233-device-grants"

func (p *peer) bind(grant string) {
	p.Grant = grant
	p.SessionPrefix = fmt.Sprintf("mesh233-%x-", sha256.Sum256([]byte(grant)))
	p.Allowed = true
}
type state struct {
	LAN []lanEntry `json:"lan,omitempty"`
	Phase    string `json:"phase"`
	URL      string `json:"url,omitempty"`
	LoginURL string `json:"loginUrl,omitempty"`
	Error    string `json:"error,omitempty"`
	Peers    []peer `json:"peers"`
}
type command struct {
	Action string `json:"action"`
	ID     string `json:"id"`
}
type gate struct {
	lan lanService
	lanPolicyPath string
	sync.Mutex
	server *tsnet.Server
	system *local.Client
	systemID string
	listen func(string, string) (net.Listener, error)
	store  ipn.StateStore
	state  state
	peers  map[string]peer
	conns  map[net.Conn]string
	out    *json.Encoder
}

func (g *gate) emit() {
	g.state.Peers = make([]peer, 0, len(g.peers))
	for id, p := range g.peers {
		if !p.Allowed && time.Since(p.Seen) > 5*time.Minute {
			delete(g.peers, id)
			continue
		}
		g.state.Peers = append(g.state.Peers, p)
	}
	sort.Slice(g.state.Peers, func(i, j int) bool { return g.state.Peers[i].ID < g.state.Peers[j].ID })
	_ = g.out.Encode(g.state)
}
func (g *gate) load() error {
	b, err := g.store.ReadState(approvalsKey)
	if errors.Is(err, ipn.ErrStateNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var records []storedPeer
	if err := json.Unmarshal(b, &records); err != nil {
		return err
	}
	for _, record := range records {
		if record.Peer.Allowed && len(record.Grant) == 64 {
			p := record.Peer
			p.bind(record.Grant)
			g.peers[p.ID] = p
		}
	}
	return nil
}
func (g *gate) save() error {
	records := []storedPeer{}
	for _, p := range g.peers {
		if p.Allowed {
			records = append(records, storedPeer{Peer: p, Grant: p.Grant})
		}
	}
	data, err := json.Marshal(records)
	if err != nil {
		return err
	}
	return g.store.WriteState(approvalsKey, data)
}
func (g *gate) update(cmd command) {
	g.Lock()
	defer g.Unlock()
	if cmd.Action == "allow-lan" || cmd.Action == "deny-lan" {
		g.setLANAccess(cmd.ID, cmd.Action == "allow-lan")
		return
	}
	p, ok := g.peers[cmd.ID]
	if !ok {
		g.emit()
		return
	}
	switch cmd.Action {
	case "approve":
		if !p.Allowed && time.Since(p.Seen) > 5*time.Minute {
			g.emit()
			return
		}
		if !p.Allowed {
			var secret [32]byte
			rand.Read(secret[:])
			p.bind(fmt.Sprintf("%x", secret))
		}
		g.peers[cmd.ID] = p
	case "deny", "revoke":
		delete(g.peers, cmd.ID)
		for c, id := range g.conns {
			if id == cmd.ID {
				delete(g.conns, c)
				_ = c.Close()
			}
		}
	default:
		g.emit()
		return
	}
	if err := g.save(); err != nil {
		delete(g.peers, cmd.ID)
		g.state.Error = "Unable to save access rules. Stop and check private storage."
		g.state.Phase = "error"
		g.emit()
		os.Exit(1)
	}
	g.emit()
}

type connKey struct{}

func (g *gate) wrap(next http.Handler, host string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(r.Host, host) && !strings.EqualFold(r.Host, host+":443") || r.Method == http.MethodConnect || r.URL.IsAbs() {
			http.Error(w, "Invalid destination", http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		lc := g.system
		var systemReady chan bool
		if lc == nil {
			var err error
			lc, err = g.server.LocalClient()
			if err != nil {
				http.Error(w, "Unavailable", 503)
				return
			}
		} else {
			remote, addrErr := netip.ParseAddrPort(r.RemoteAddr)
			if addrErr != nil || !tailnetV4.Contains(remote.Addr().Unmap()) {
				http.Error(w, "Private network required", http.StatusForbidden)
				return
			}
			// Verify the local account and the caller concurrently for every system-mode request.
			systemReady = make(chan bool, 1)
			go func() {
				status, err := lc.StatusWithoutPeers(ctx)
				systemReady <- err == nil && status != nil && status.Self != nil &&
					string(status.Self.ID) == g.systemID && status.BackendState == "Running"
			}()
		}
		who, err := lc.WhoIs(ctx, r.RemoteAddr)
		if systemReady != nil && !(<-systemReady) {
			http.Error(w, "Check system Tailscale", http.StatusServiceUnavailable)
			return
		}
		cancel()
		if err != nil || who == nil || who.Node == nil || who.Node.StableID == "" {
			http.Error(w, "Unknown device", 403)
			return
		}
		id := string(who.Node.StableID)
		conn := r.Context().Value(connKey{}).(net.Conn)
		g.Lock()
		p, ok := g.peers[id]
		if !ok || !p.Allowed {
			if !ok || time.Since(p.Seen) > 5*time.Minute {
				g.emit()
				if len(g.peers) < 256 {
					name := strings.TrimSuffix(who.Node.Name, ".")
					if who.UserProfile != nil && who.UserProfile.LoginName != "" {
						name += " · " + who.UserProfile.LoginName
					}
					p = peer{ID: id, Name: name, Code: fmt.Sprintf("%X", sha256.Sum256([]byte(id)))[:8], Seen: time.Now()}
					g.peers[id] = p
					g.emit()
				}
			}
			g.Unlock()
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "Approve this device in Sharing & access on the host, then retry.", http.StatusForbidden)
			return
		}
		if r.URL.Path == node.LANDiscovery {
			invite := g.invite(p)
			g.Unlock()
			serveInvite(w, r, invite)
			return
		}
		g.conns[conn] = id
		g.Unlock()
		r.Header.Set("X-T3-Mesh-Grant", p.Grant)
		defer func() { g.Lock(); delete(g.conns, conn); g.Unlock() }()
		next.ServeHTTP(w, r)
	})
}

var tailnetV4 = netip.MustParsePrefix("100.64.0.0/10")

func (g *gate) serveSystem(ctx context.Context, upstream *url.URL) error {
	check, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	st, err := g.system.StatusWithoutPeers(check)
	if err != nil || st.BackendState != "Running" || st.Self == nil || st.Self.ID == "" {
		return errors.New("Connect this PC to Tailscale, then retry.")
	}
	var ip netip.Addr
	for _, addr := range st.TailscaleIPs {
		if tailnetV4.Contains(addr) { ip = addr; break }
	}
	if !ip.IsValid() { return errors.New("Waiting for this PC’s Tailscale IPv4 address.") }
	g.systemID = string(st.Self.ID)
	host, config, err := node.PrivateIdentity(g.store, g.systemID)
	if err != nil { return errors.New("Could not open the private application certificate.") }
	listen := g.listen
	if listen == nil { listen = net.Listen }
	ln, err := listen("tcp", net.JoinHostPort(ip.String(), "443"))
	if err != nil { return errors.New("TCP 443 on this PC’s Tailscale address is busy. Check Tailscale Serve or use Embedded Tailscale.") }
	return g.serveListener(ctx, upstream, "http://", host, tls.NewListener(ln, config))
}

func (g *gate) serve(ctx context.Context, upstream *url.URL) error {
	if g.system != nil { return g.serveSystem(ctx, upstream) }
	st, err := node.Connect(ctx, g.server)
	if err != nil {
		return errors.New("Could not join the tailnet. Retry sign-in.")
	}
	if st.Self == nil || st.Self.ID == "" {
		return errors.New("Waiting for a tailnet device identity. Retry after approval.")
	}
	g.systemID = string(st.Self.ID)
	host := strings.ToLower(strings.TrimSuffix(st.Self.DNSName, "."))
	scheme := "https://"
	var ln net.Listener
	if len(st.CertDomains) > 0 && node.Host(host) {
		ln, err = g.server.ListenTLS("tcp", ":443")
	} else {
		var config *tls.Config
		host, config, err = node.PrivateIdentity(g.server.Store, string(st.Self.ID))
		if err != nil { return errors.New("Could not load the private certificate.") }
		ln, err = g.server.Listen("tcp", ":443")
		if err == nil { ln = tls.NewListener(ln, config) }
		scheme = "http://"
	}
	if err != nil {
		return errors.New("Unable to open the private HTTPS listener.")
	}
	return g.serveListener(ctx, upstream, scheme, host, ln)
}

func (g *gate) serveListener(ctx context.Context, upstream *url.URL, scheme, host string, ln net.Listener) error {
	defer ln.Close()
	stop := context.AfterFunc(ctx, func() { ln.Close() })
	defer stop()
	proxy := upstreamProxy(upstream, host)
	srv := &http.Server{
		Handler: g.wrap(proxy, host), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context { return context.WithValue(ctx, connKey{}, c) },
	}
	localCtx, stopLocal := context.WithCancel(ctx)
	defer stopLocal()
	g.Lock()
	g.state = state{Phase: "online", URL: scheme + host}
	if g.lanPolicyPath != "" {
		go g.serveLAN(localCtx, host, proxy)
	}
	g.emit()
	g.Unlock()
	return srv.Serve(ln)
}

func upstreamProxy(upstream *url.URL, host string) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(upstream)
		pr.Out.Host = pr.In.Host
		for k := range pr.Out.Header {
			h := strings.ToLower(k)
			if strings.HasPrefix(h, "tailscale-") || strings.HasPrefix(h, "x-forwarded-") || h == "forwarded" || h == "x-real-ip" {
				pr.Out.Header.Del(k)
			}
		}
		pr.SetXForwarded()
		// DPoP covers the URL seen by the phone, including the private alias scheme.
		if node.Pinned(host) {
			pr.Out.Header.Set("X-Forwarded-Proto", "http")
		}
		pr.Out.Header.Set("X-T3-Mesh-Grant", pr.In.Header.Get("X-T3-Mesh-Grant"))
	}}
}

func main() {
	dir := flag.String("state", "", "private state directory")
	target := flag.String("upstream", "", "local HTTP endpoint")
	system := flag.Bool("system", false, "use the existing Tailscale service")
	flag.Parse()
	u, err := url.Parse(*target)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil || !filepath.IsAbs(*dir) {
		os.Exit(2)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	g := &gate{lanPolicyPath: filepath.Join(*dir, "lan-access.json"), peers: map[string]peer{}, conns: map[net.Conn]string{}, out: json.NewEncoder(os.Stdout)}
	g.state.Phase = "starting"
	scan := bufio.NewScanner(os.Stdin)
	if !scan.Scan() { return }
	if *system {
		g.system = new(local.Client)
		g.store, err = node.OpenSystemStore(filepath.Join(*dir, "system"), scan.Text())
		if err != nil { os.Exit(4) }
	} else {
	s, err := node.New(filepath.Join(*dir, "node"), "t3code-233-host", scan.Text(), func(link string) {
		g.Lock()
		defer g.Unlock()
		if g.state.Phase != "online" {
			g.state = state{Phase: "login", LoginURL: link}
			g.emit()
		}
	})
	if err != nil {
		os.Exit(4)
	}
	g.server = s
	g.store = s.Store
	defer s.Close()
	}
	if err := g.load(); err != nil {
		os.Exit(3)
	}
	g.emit()
	go func() {
		if err := g.serve(ctx, u); err != nil && ctx.Err() == nil {
			g.Lock()
			g.state = state{Phase: "error", Error: err.Error()}
			g.emit()
			g.Unlock()
		}
	}()
	for scan.Scan() {
		var cmd command
		if json.Unmarshal(scan.Bytes(), &cmd) != nil {
			continue
		}
		if cmd.Action == "stop" {
			break
		}
		if cmd.Action == "logout" {
			if g.system != nil { break }
			t, done := context.WithTimeout(ctx, 5*time.Second)
			if lc, err := g.server.LocalClient(); err == nil {
				_ = lc.Logout(t)
			}
			done()
			break
		}
		g.update(cmd)
	}
	cancel()
}
