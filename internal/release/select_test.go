package release

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The updater takes the router's installer from an official Release, and nothing from one
// FakeLatest makes invalid, as the router install test serves them.
func TestSelectPackage(t *testing.T) {
	for _, format := range Formats {
		dir := t.TempDir()
		name := PackageName("1.2.3", format, "aarch64_generic")
		if err := os.WriteFile(filepath.Join(dir, name), []byte("installer"), 0o644); err != nil {
			t.Fatal(err)
		}
		response := filepath.Join(dir, "latest.json")
		if _, err := FakeLatest(dir, response, "", ""); err != nil {
			t.Fatal(err)
		}
		data, _ := os.ReadFile(response)
		got, err := SelectPackage(data, format, "aarch64_generic")
		digest, _ := Digest(filepath.Join(dir, name))
		if err != nil || got != (Selected{Version: "1.2.3", Name: name, Digest: digest, Size: 9}) {
			t.Fatal(format, got, err)
		}
		// Another router's architecture, or one the Release has no installer for in this format.
		if got, err := SelectPackage(data, format, "x86_64"); err != nil || got.Name != PackageName("1.2.3", format, "x86_64") {
			t.Fatal(got, err)
		}
		other := map[string]string{"ipk": "riscv64_generic", "apk": "riscv64_riscv64"}[format]
		for _, arch := range []string{other, "", "sparc"} {
			if _, err := SelectPackage(data, format, arch); err == nil {
				t.Fatal(format, arch)
			}
		}
		for _, invalid := range FakeLatestInvalid {
			if _, err := FakeLatest(dir, response, invalid, ""); err != nil {
				t.Fatal(err)
			}
			bad, _ := os.ReadFile(response)
			if _, err := SelectPackage(bad, format, "aarch64_generic"); err == nil {
				t.Fatal(format, invalid)
			}
		}
		// What GitHub never sends: each changed field fails the whole Release.
		for _, edit := range [][2]string{
			{`"size":9,`, `"size":9.5,`},
			{`"size":9,`, `"size":"9",`},
			{`"size":9,`, `"size":0,`},
			{`"state":"uploaded"`, `"state":"new"`},
			{`"draft":false`, `"draft":null`},
			{`"prerelease":false,`, ``},
			{`"tag_name":"v1.2.3"`, `"tag_name":"v01.2.3"`},
			{`"tag_name":"v1.2.3"`, `"tag_name":1`},
			{`"assets":[`, `"assets":{"a":[`},
			{`sha256:` + digest, `sha256:` + strings.ToUpper(digest)},
		} {
			changed := strings.Replace(string(data), edit[0], edit[1], 1)
			if changed == string(data) {
				t.Fatal("fixture lacks", edit[0])
			}
			if _, err := SelectPackage([]byte(changed), format, "aarch64_generic"); err == nil {
				t.Fatal(format, edit)
			}
		}
	}
}
