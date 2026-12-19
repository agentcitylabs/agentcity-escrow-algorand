// Lab-only Falcon-1024 signer for the AVM falcon_verify experiment.
//
// It uses github.com/algorand/falcon v0.2.0, the version go-algorand 5.1.2
// pins for falcon_verify. Keys are derived from a seed given on the command
// line so test vectors are reproducible; they are test keys and must never
// authorize anything outside the lab.
//
// Usage:
//   falcon-signer keygen <seed-hex>                -> {"publicKey": hex}
//   falcon-signer sign <seed-hex> <message-hex>    -> {"publicKey": hex, "signature": hex}
package main

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"

	"github.com/algorand/falcon"
)

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}

func main() {
	if len(os.Args) < 3 {
		fail(fmt.Errorf("usage: falcon-signer keygen <seed-hex> | sign <seed-hex> <message-hex>"))
	}
	seed, err := hex.DecodeString(os.Args[2])
	if err != nil || len(seed) < 32 {
		fail(fmt.Errorf("seed must be at least 32 bytes of hex"))
	}
	pk, sk, err := falcon.GenerateKey(seed)
	if err != nil {
		fail(err)
	}
	out := map[string]string{"publicKey": hex.EncodeToString(pk[:])}
	if os.Args[1] == "sign" {
		if len(os.Args) < 4 {
			fail(fmt.Errorf("sign needs a message"))
		}
		msg, err := hex.DecodeString(os.Args[3])
		if err != nil {
			fail(err)
		}
		sig, err := sk.SignCompressed(msg)
		if err != nil {
			fail(err)
		}
		if err := pk.Verify(sig, msg); err != nil {
			fail(fmt.Errorf("self-check failed: %w", err))
		}
		out["signature"] = hex.EncodeToString(sig)
	}
	_ = json.NewEncoder(os.Stdout).Encode(out)
}
