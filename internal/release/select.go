package release

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
)

// Repo is the GitHub repository of the official Releases.
const Repo = "HyperPteLtd/openwrt-hyper"

// Selected is the installer a router takes from a Release.
type Selected struct {
	Version, Name, Digest string
	Size                  int64
}

var digestPattern = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)

// errRelease is every reason a Release is not taken: the updater reports one.
var errRelease = errors.New("invalid official package release")

// SelectPackage reads GitHub's latest-release response and returns the installer for a router
// of this package format (ipk or apk) and architecture. The Release must be the official one,
// published, and complete: every installer once, each at its GitHub address with its size and
// SHA-256 digest, and the sums.
func SelectPackage(data []byte, format, arch string) (Selected, error) {
	var r struct {
		TagName           *string `json:"tag_name"`
		HTMLURL           string  `json:"html_url"`
		Draft, Prerelease *bool
		Assets            []struct {
			Name, State string
			Size        json.RawMessage
			Digest      *string
			Download    string `json:"browser_download_url"`
		}
	}
	if json.Unmarshal(data, &r) != nil || r.TagName == nil || r.Draft == nil || *r.Draft || r.Prerelease == nil || *r.Prerelease {
		return Selected{}, errRelease
	}
	tag := *r.TagName
	version := tag[min(1, len(tag)):]
	if len(tag) > 65 || tag != "v"+version || !ValidVersion(version) || r.HTMLURL != "https://github.com/"+Repo+"/releases/tag/"+tag {
		return Selected{}, errRelease
	}
	names := ReleaseNames(version)
	if len(r.Assets) != len(names) || !slices.Contains(Arches[format], arch) {
		return Selected{}, errRelease
	}
	var selected Selected
	for _, name := range names {
		found := 0
		for _, a := range r.Assets {
			if a.Name != name {
				continue
			}
			found++
			// A JSON integer: no string, fraction or exponent.
			size, e := strconv.ParseInt(string(a.Size), 10, 64)
			if name != SumsName && (a.State != "uploaded" || a.Download != AssetURL(Repo, tag, name) || e != nil || size < 1 ||
				size > 256<<20 || a.Digest == nil || !digestPattern.MatchString(*a.Digest)) {
				return Selected{}, errRelease
			}
			if name == PackageName(version, format, arch) {
				selected = Selected{Version: version, Name: name, Digest: (*a.Digest)[len("sha256:"):], Size: size}
			}
		}
		if found != 1 {
			return Selected{}, errRelease
		}
	}
	return selected, nil
}
