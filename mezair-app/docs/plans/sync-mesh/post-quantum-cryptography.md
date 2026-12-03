# Sync & Mesh post-quantum cryptography

Sync & Mesh encrypts synced content, artifacts, job payloads, browser
workspace traffic and live Mesh frames end to end with AES-256-GCM. The
backend sees replication and routing metadata. The Mesh broker issues
short-lived admission proof keys. Session traffic keys stay at the endpoints.

- Sync identities carry separate static X25519, X-Wing and ML-DSA-65 public
  keys. Automatic enrollment binds the complete identity using a static
  X25519 proof and an ML-DSA-65 signature. Manual verification compares
  short authentication strings derived from both complete identities.
  Out-of-band pairing uses a one-time random secret.
- Sync account keys, task keys, environment credential grants and browser
  workspace keys are sealed with X-Wing. Account-key wraps require a static
  sender MAC and an ML-DSA-65 signature that also binds the recipient.
- Mesh protocol v2 requires X-Wing for the broker admission proof key and
  the host session token. LAN and relayed routes share that protocol. The
  backend advertises the `sync/3` and `mesh/3` profiles.
- Recovery v2 derives separate encryption, Ed25519 and ML-DSA-65 keys from
  the recovery code. The AES-GCM bundle binds the verifier in its associated
  data, and recovery authorisation requires both signatures.
- Organisation Factory definitions and runs use X-Wing to wrap snapshot
  content keys per recipient. The organisation key is derived from the
  account data key and remains pinned in the hosted registry.

X-Wing combines X25519 and ML-KEM-768. Mezair uses the general-purpose
parameter set from FIPS 203. NSA CNSA 2.0 specifies ML-KEM-1024 and ML-DSA-87
for US National Security Systems. Mezair's implementation uses
`@noble/post-quantum` 0.7.1. The library documents its self-audit and runtime
timing limitations. Mezair has not independently audited this protocol.

[NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final),
[NSA CNSA 2.0 FAQ](https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF),
[X-Wing specification](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/),
[Noble security notes](https://github.com/paulmillr/noble-post-quantum#security)
