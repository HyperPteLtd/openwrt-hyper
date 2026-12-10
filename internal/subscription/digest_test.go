package subscription

import "testing"

// A digest names a rule set by its SHA-256, without reading its bytes, and leaves the profile as
// it was.
func TestRoutingDigestNamesSetsByTheirHash(t *testing.T) {
	p := setHeavyProfile()
	q := setHeavyProfile()
	q.BinarySets[3].SHA256 = "changed"
	if digest(p.routing()) == digest(q.routing()) || digest(p.hashed()) == digest(q.hashed()) {
		t.Fatal("a changed rule set reads the same")
	}
	if p.BinarySets[0].Data == nil {
		t.Fatal("the digest emptied the profile's rule set")
	}
	same := setHeavyProfile()
	same.BinarySets[3].Data = []byte("other bytes under the same hash")
	if digest(p.routing()) != digest(same.routing()) || digest(p.hashed()) != digest(same.hashed()) {
		t.Fatal("the digest still reads the rule sets' bytes")
	}
}
