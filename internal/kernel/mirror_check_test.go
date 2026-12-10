package kernel

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/HyperPteLtd/openwrt-hyper/internal/mirror"
)

// A copy that fails its size and SHA-256 check moves on to the next download address, and only
// an address whose copy passed is remembered.
func TestDownloadSkipsACopyThatFailsItsCheck(t *testing.T) {
	const tag = "v1.19.0"
	name := assetName(tag, "amd64")
	good, bad := []byte("the release archive"), []byte("<html>busy</html>")
	direct := origin + "/" + tag + "/" + name
	serveReleases(t, map[string][]byte{direct: bad, mirror.Defaults[0] + direct: good})
	old := mirror.StateFile
	mirror.StateFile = filepath.Join(t.TempDir(), "download-mirror")
	t.Cleanup(func() { mirror.StateFile = old })

	dst := filepath.Join(t.TempDir(), name)
	if err := downloadArchive(context.Background(), Source{}, tag, name, dst, pin{Name: name, Size: int64(len(good)), Hash: Digest(good)}); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(dst); !bytes.Equal(b, good) {
		t.Fatalf("%q", b)
	}
	if mirror.Preferred() != mirror.Defaults[0] {
		t.Fatalf("remembered %q", mirror.Preferred())
	}
}

// Where GitHub cannot be reached and a mirror's copy fails its check, the check is the error:
// it is no temporary outage to retry.
func TestDownloadReportsTheFailedCheckOverAnUnreachableAddress(t *testing.T) {
	const tag = "v1.19.0"
	name := assetName(tag, "amd64")
	direct := origin + "/" + tag + "/" + name
	old := httpClient
	httpClient = &http.Client{Transport: releaseTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() == mirror.Defaults[0]+direct {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("<html>busy</html>")), Header: make(http.Header)}, nil
		}
		return nil, errors.New("connection refused")
	})}
	t.Cleanup(func() { httpClient = old })
	oldState := mirror.StateFile
	mirror.StateFile = filepath.Join(t.TempDir(), "download-mirror")
	t.Cleanup(func() { mirror.StateFile = oldState })

	err := downloadArchive(context.Background(), Source{}, tag, name, filepath.Join(t.TempDir(), name), pin{Name: name, Size: 19, Hash: Digest([]byte("the release archive"))})
	if err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatal(err)
	}
	if mirror.Preferred() != "" {
		t.Fatal("a failed copy was remembered")
	}
}
