package mesh

import (
	"encoding/json"
	"net"
	"sync"

	"tailscale.com/net/netmon"
)

type deviceInterface struct {
	Name string
	Index int
	MTU int
	Addresses []string
	Loopback bool
}

var interfaces struct {
	sync.RWMutex
	current []netmon.Interface
}

func init() {
	// Android restricts the netlink requests used by net.Interfaces.
	netmon.RegisterInterfaceGetter(func() ([]netmon.Interface, error) {
		interfaces.RLock()
		defer interfaces.RUnlock()
		return append([]netmon.Interface(nil), interfaces.current...), nil
	})
}

func SetInterfaces(data, defaultRoute, gateway string) error {
	var rows []deviceInterface
	if err := json.Unmarshal([]byte(data), &rows); err != nil { return err }
	list := make([]netmon.Interface, 0, len(rows))
	for _, row := range rows {
		flags := net.FlagUp | net.FlagRunning
		if row.Loopback { flags |= net.FlagLoopback } else { flags |= net.FlagMulticast | net.FlagBroadcast }
		entry := netmon.Interface{
			Interface: &net.Interface{Name: row.Name, Index: row.Index, MTU: row.MTU, Flags: flags},
			AltAddrs: []net.Addr{},
		}
		for _, raw := range row.Addresses {
			ip, network, err := net.ParseCIDR(raw)
			if err != nil { continue }
			network.IP = ip
			entry.AltAddrs = append(entry.AltAddrs, network)
		}
		list = append(list, entry)
	}
	var local []string
	for _, row := range rows {
		if !row.Loopback && row.Name == defaultRoute { local = append(local, row.Addresses...) }
	}
	changed := setLocalSubnets(local)
	interfaces.Lock()
	interfaces.current = list
	interfaces.Unlock()
	netmon.UpdateLastKnownDefaultRouteInterface(defaultRoute)
	netmon.UpdateLastKnownDefaultGateway(gateway)
	mu.Lock()
	defer mu.Unlock()
	if c := current; c != nil {
		if changed { c.networkChangedLocked() }
		if c.status.Phase != "online" { return nil }
		if monitor, ok := c.server.Sys().NetMon.GetOK(); ok { monitor.InjectEvent() }
	}
	return nil
}
