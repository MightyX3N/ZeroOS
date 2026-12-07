package apps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/huin/goupnp/dcps/internetgateway2"
	natpmp "github.com/jackpal/go-nat-pmp"
	"github.com/vishvananda/netlink"
)

// Asking the router to forward ports, with the two ways home routers take
// such requests: UPnP (most routers) and NAT-PMP (Apple's, and many others).
//
// A router only forwards to the device that asks, so ZeroOS runs this as a
// small helper inside the app's own network ("zeroos _portmap"), from the app's
// own address on the home network.

// igd is the part of a router's UPnP service that forwards ports.
type igd interface {
	AddPortMappingCtx(ctx context.Context, remoteHost string, externalPort uint16, protocol string, internalPort uint16, internalClient string, enabled bool, description string, leaseDuration uint32) error
	DeletePortMappingCtx(ctx context.Context, remoteHost string, externalPort uint16, protocol string) error
	GetExternalIPAddressCtx(ctx context.Context) (string, error)
}

func findIGD(ctx context.Context) (igd, error) {
	if c, _, err := internetgateway2.NewWANIPConnection2ClientsCtx(ctx); err == nil && len(c) > 0 {
		return c[0], nil
	}
	if c, _, err := internetgateway2.NewWANIPConnection1ClientsCtx(ctx); err == nil && len(c) > 0 {
		return c[0], nil
	}
	if c, _, err := internetgateway2.NewWANPPPConnection1ClientsCtx(ctx); err == nil && len(c) > 0 {
		return c[0], nil
	}
	return nil, errors.New("no UPnP router answered")
}

// defaultGateway is the router of the network this runs in.
func defaultGateway() (net.IP, net.IP) {
	routes, err := netlink.RouteList(nil, netlink.FAMILY_V4)
	if err != nil {
		return nil, nil
	}
	for _, r := range routes {
		if (r.Dst == nil || r.Dst.String() == "0.0.0.0/0") && r.Gw != nil {
			conn, err := net.Dial("udp4", net.JoinHostPort(r.Gw.String(), "9"))
			if err != nil {
				return r.Gw, nil
			}
			local := conn.LocalAddr().(*net.UDPAddr).IP
			conn.Close()
			return r.Gw, local
		}
	}
	return nil, nil
}

// PortMapMain is "zeroos _portmap add|del proto:ext:int... --name text".
// It prints what the router said, as JSON.
func PortMapMain(args []string) {
	reply := portmapReply{Way: "manual"}
	defer func() {
		b, _ := json.Marshal(reply)
		fmt.Println(string(b))
	}()
	if len(args) < 1 {
		reply.Error = "nothing asked"
		return
	}
	remove := args[0] == "del"
	name := "ZeroOS"
	type want struct {
		proto    string
		ext, int int
	}
	var list []want
	var gwArg, localArg net.IP
	for i := 1; i < len(args); i++ {
		if args[i] == "--name" && i+1 < len(args) {
			name = args[i+1]
			i++
			continue
		}
		if args[i] == "--via" && i+2 < len(args) { // the router, and the address asked for
			gwArg, localArg = net.ParseIP(args[i+1]), net.ParseIP(args[i+2])
			i += 2
			continue
		}
		f := strings.Split(args[i], ":")
		if len(f) != 3 {
			continue
		}
		e, _ := strconv.Atoi(f[1])
		n, _ := strconv.Atoi(f[2])
		list = append(list, want{f[0], e, n})
	}
	reply.OK = make([]bool, len(list))
	gw, local := defaultGateway()
	if gwArg != nil && localArg != nil {
		gw, local = gwArg, localArg
	}
	if gw == nil || local == nil {
		reply.Error = "this network has no router"
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	if dev, err := findIGD(ctx); err == nil {
		reply.Way = "upnp"
		for i, w := range list {
			proto := strings.ToUpper(w.proto)
			if remove {
				reply.OK[i] = dev.DeletePortMappingCtx(ctx, "", uint16(w.ext), proto) == nil
				continue
			}
			// an hour, asked again every 20 minutes; a router that only takes
			// forwards that never run out gets one of those
			err := dev.AddPortMappingCtx(ctx, "", uint16(w.ext), proto, uint16(w.int), local.String(), true, name, 3600)
			if err != nil {
				err = dev.AddPortMappingCtx(ctx, "", uint16(w.ext), proto, uint16(w.int), local.String(), true, name, 0)
			}
			reply.OK[i] = err == nil
			if err != nil && reply.Error == "" {
				reply.Error = err.Error()
			}
		}
		if ip, err := dev.GetExternalIPAddressCtx(ctx); err == nil {
			reply.External = ip
		}
		return
	}
	c := natpmp.NewClientWithTimeout(gw, 3*time.Second)
	ext, err := c.GetExternalAddress()
	if err != nil {
		reply.Error = "the router doesn't take requests to forward ports (UPnP and NAT-PMP are off, or it has neither)"
		return
	}
	reply.Way = "natpmp"
	reply.External = net.IP(ext.ExternalIPAddress[:]).String()
	for i, w := range list {
		life := 7200
		if remove {
			life = 0
		}
		r, err := c.AddPortMapping(w.proto, w.int, w.ext, life)
		reply.OK[i] = err == nil && (remove || int(r.MappedExternalPort) == w.ext)
		if err != nil && reply.Error == "" {
			reply.Error = err.Error()
		}
	}
	_ = os.Stdout.Sync()
}
