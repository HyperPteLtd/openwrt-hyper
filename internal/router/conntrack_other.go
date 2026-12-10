//go:build !linux

package router

import "hash/maphash"

func dumpConntrack(*maphash.Hash, func(), func(ctFlow)) (bool, error) { return false, errNoNetlink }
