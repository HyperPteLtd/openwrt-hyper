//go:build linux

package router

import (
	"encoding/binary"
	"errors"
	"hash/maphash"

	"golang.org/x/sys/unix"
)

// dumpConntrack visits every tracked connection over ctnetlink, which resumes where the last
// receive stopped, and calls started before the first. It fails with errNoNetlink, visiting
// none, when the kernel cannot answer.
func dumpConntrack(h *maphash.Hash, started func(), visit func(ctFlow)) (counted bool, err error) {
	fd, err := unix.Socket(unix.AF_NETLINK, unix.SOCK_RAW|unix.SOCK_CLOEXEC, unix.NETLINK_NETFILTER)
	if err != nil {
		return false, unsupported(err)
	}
	defer unix.Close(fd)
	timeout := unix.Timeval{Sec: 2}
	if err = unix.SetsockoptTimeval(fd, unix.SOL_SOCKET, unix.SO_RCVTIMEO, &timeout); err != nil {
		return false, err
	}
	// nlmsghdr and nfgenmsg: every family, as AF_UNSPEC.
	req := make([]byte, unix.SizeofNlMsghdr+4)
	binary.NativeEndian.PutUint32(req[0:], uint32(len(req)))
	binary.NativeEndian.PutUint16(req[4:], nfnlSubsysCT<<8|ipctnlMsgCtGet)
	binary.NativeEndian.PutUint16(req[6:], unix.NLM_F_REQUEST|unix.NLM_F_DUMP)
	binary.NativeEndian.PutUint32(req[8:], 1)
	req[16], req[17] = unix.AF_UNSPEC, unix.NFNETLINK_V0
	if err = unix.Sendto(fd, req, 0, &unix.SockaddrNetlink{Family: unix.AF_NETLINK}); err != nil {
		return false, unsupported(err)
	}
	begun, entries, withBytes := false, 0, 0
	begin := func() {
		if !begun {
			begun = true
			started()
		}
	}
	buf := make([]byte, 64<<10)
	for {
		n, _, err := unix.Recvfrom(fd, buf, 0)
		if err == unix.EINTR {
			continue
		}
		if err == nil {
			var done bool
			done, err = ctBatch(buf[:n], h, func(c ctFlow, counts bool) {
				begin()
				entries++
				if counts {
					withBytes++
					visit(c)
				}
			})
			if err == nil && done {
				begin()
				return entries == 0 || withBytes > 0, nil
			}
		}
		if err != nil {
			if !begun {
				return false, unsupported(err)
			}
			return false, err
		}
	}
}

// unsupported turns the answers of a kernel without ctnetlink (nfnetlink answers EINVAL for a
// subsystem it has no module for) or that refuses it into errNoNetlink. Anything else, such as
// a timeout, fails only this read.
func unsupported(err error) error {
	for _, no := range []error{unix.EINVAL, unix.EOPNOTSUPP, unix.EPROTONOSUPPORT, unix.EAFNOSUPPORT, unix.EPERM, unix.EACCES} {
		if errors.Is(err, no) {
			return errNoNetlink
		}
	}
	return err
}
