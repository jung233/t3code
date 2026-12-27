//go:build meshcheck && !android

package mesh

import (
	"context"
	"net"

	"github.com/jung233/t3code/mesh/internal/node"

	"tailscale.com/tsnet"
)

func OpenFixtureLAN(ctx context.Context, address, host string, info node.LANInvite) (net.Conn, error) {
	return openLAN(ctx, address, host, info, &net.Dialer{})
}

// StartFixture attaches the mobile transport to an isolated test tailnet.
func StartFixture(parent context.Context, s *tsnet.Server, host string) {
	ctx, cancel := context.WithCancel(parent)
	c := &client{ctx:ctx, cancel:cancel, server:s, hosts:map[string]bool{host:true}, status:state{Phase:"starting"}}
	if err := c.openProxy(); err != nil { panic(err) }
}
