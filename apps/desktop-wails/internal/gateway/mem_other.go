//go:build !unix

package gateway

func processRSSBytes() uint64 {
	return 0
}
