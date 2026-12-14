# Signed bytes

The input to a cryptographic operation is a byte sequence. A proof about
the record that produced those bytes requires a unique decoding result.
[JsonRoundTrip](RoundTrip.dfy) checks a total decoder on canonical emissions
at arbitrary depth, including objects, arrays and quoted strings. It returns
the original tree and the exact unconsumed suffix. [UniqueDocument](RoundTrip.dfy)
then derives injectivity. The suffix can be empty or a structural boundary
such as a comma, closing bracket or padding space.

[Strings](Strings.dfy) works on UTF-8 octets, with unpaired UTF-16 surrogates
represented separately until escaping. It checks the short escapes, four-digit
hex escapes, quote and backslash handling. Field order, the conversion of
well-formed Unicode to UTF-8, the spelling of normalized primitive JSON values
and the parser's semantics on valid canonical strings are the host interface.
The reference reader is for emitted documents. No proof relies on how it
treats arbitrary malformed input.

[The generator](source.mjs) reads TypeScript object literals and projects their
actual expressions into ordered Dafny fields. It checks the dimensions from
the cryptographic module and the use of the two distinct HPKE contexts.
[WireAgreement](Pairing.dfy) uses the generated projections to recover
agreement on the route, program, applicant keys, account, name, request ID and
the complete roster. The premise is equality of the byte inputs for each
operation. It is the bridge from the ideal tag or signature origin result.
[PaddingDoesNotMerge](Pairing.dfy) checks the fixed-size join document.
[FixedPairInput](Pairing.dfy) proves there is only one split of a fingerprint
input at the configured public key lengths.

[GroupAdmissionBytes](Invitation.dfy) checks canonical emissions of the
group invitation and the external join request. The source reader derives
the fields from the two TypeScript constructors. The invitation binds the
issuer address and signing key, the role and limits. The request binds both
applicant keys. Both documents name the same invitation key and room after
verification. Numeric fields use the normalized JSON spelling of the number.
The current external request omits the optional seat field.

All these results require binding authenticators. No finite hash, fingerprint
or sequence of displayed digits is mathematically collision-free. Their
resistance to a feasible attacker is an assumption. Replacing the encryption
key with the signing key or substituting an agent name for the device in the
TypeScript input must break two independent uniqueness proofs in CI.

## Messages and signatures

[Message](Message.dfy) uses the actual v4 and v5 template expressions and
the address statement layout from seal.ts. Each field is a normalized line.
A null reply maps to an empty line. A non-null reply is a nonempty message ID.
The client validates the JSON types and syntax before accepting a room
signature, including the positive integer epoch. This matters because a
JavaScript array can interpolate to the same text as its single element.

[RoomRecipients](Framing.dfy) proves multiset equality even when either
input list was reordered. [NoRewrap](Framing.dfy) then uses the
no-duplicate-digest check to give equality of each matched wrapped key.
[SignedKinds](Domains.dfy) distinguishes byte prefixes across address, direct,
group and object documents. Address comparisons append the missing final
line feed to both candidate byte strings. [SignedDocumentRole](Domains.dfy)
recovers the checked kind of an object including membership, grant and join.
The proof does not assume distinct keys for each protocol message type.
