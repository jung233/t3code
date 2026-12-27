package node

import "net/netip"

const LANPort = "49331"
const LANDiscovery = "/.well-known/t3/mesh-lan"

type LANInvite struct {
	Pin       string   `json:"pin"`
	Addresses []string `json:"addresses"`
	Disabled  []string `json:"disabled,omitempty"`
	Token     string   `json:"token"`
}

func PrivateIPv4(s string) bool {
	ip, err := netip.ParseAddr(s)
	return err == nil && ip.Is4() && ip.IsPrivate() && ip.String() == s
}
