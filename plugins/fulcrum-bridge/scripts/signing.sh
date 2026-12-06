#!/usr/bin/env bash
# Stable local code signing for Fulcrum Bridge.
#
# macOS ties Reminders/Calendar permission to an app's designated requirement. An ad-hoc signature's
# requirement is its code hash, so every rebuild looked like a new app and asked again. Signing with one
# long-lived self-signed certificate pins the requirement to that certificate instead
# (`identifier "com.fulcrum.bridge" and certificate leaf = H"…"`), so permissions survive rebuilds.
#
# The certificate and its private key live in their own keychain, outside the repo:
#   ~/Library/Application Support/FulcrumBridge Signing/
# Keep that folder. Losing it means one more round of permission prompts with a new certificate.
# Nothing is added to the login keychain, nothing is trusted system-wide, and Apple is never contacted;
# the keychain is put on the search list only for the moment codesign runs.
#
#   scripts/signing.sh setup          create the certificate (once; no-op if it exists)
#   scripts/signing.sh sign <app>     sign an .app with it (runs setup first if needed)
#   scripts/signing.sh info           show the certificate
set -euo pipefail

NAME="Fulcrum Bridge Local Signing"
IDENTIFIER="com.fulcrum.bridge"
DIR="$HOME/Library/Application Support/FulcrumBridge Signing"
KC="$DIR/signing.keychain-db"
PWFILE="$DIR/keychain-password"
CERT="$DIR/certificate.pem"

setup() {
	if [[ -f "$KC" && -f "$PWFILE" && -f "$CERT" ]]; then
		return 0
	fi
	if [[ -e "$KC" || -e "$CERT" ]]; then
		echo "signing: $DIR is incomplete; move it aside and run setup again." >&2
		exit 1
	fi
	echo "==> Creating local signing certificate in $DIR"
	mkdir -p "$DIR"
	chmod 700 "$DIR"
	local tmp
	tmp="$(mktemp -d)"
	trap 'rm -rf "$tmp"' RETURN
	(umask 077 && openssl rand -hex 32 >"$PWFILE")
	local pw p12pw
	pw="$(cat "$PWFILE")"
	p12pw="$(openssl rand -hex 16)"
	cat >"$tmp/req.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
	openssl req -x509 -newkey rsa:3072 -nodes -days 7300 -config "$tmp/req.cnf" \
		-keyout "$tmp/key.pem" -out "$CERT" 2>/dev/null
	# -legacy: macOS's `security import` can't read OpenSSL 3's default PKCS#12 encryption.
	openssl pkcs12 -export -legacy -inkey "$tmp/key.pem" -in "$CERT" -name "$NAME" \
		-out "$tmp/identity.p12" -passout "pass:$p12pw"
	security create-keychain -p "$pw" "$KC"
	security set-keychain-settings "$KC" # no auto-lock timeout
	security unlock-keychain -p "$pw" "$KC"
	security import "$tmp/identity.p12" -k "$KC" -P "$p12pw" -T /usr/bin/codesign >/dev/null
	# Let codesign use the key without a GUI prompt.
	security set-key-partition-list -S apple-tool:,apple: -s -k "$pw" "$KC" >/dev/null
	echo "==> Certificate: $(fingerprint)"
}

fingerprint() {
	openssl x509 -in "$CERT" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :
}

sign() {
	local app="$1"
	setup
	security unlock-keychain -p "$(cat "$PWFILE")" "$KC"
	# codesign finds the identity through the search list; restore the original list however this exits.
	local original
	original="$(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"$//')"
	local -a keep=()
	while IFS= read -r k; do [[ -n "$k" ]] && keep+=("$k"); done <<<"$original"
	trap 'security list-keychains -d user -s "${keep[@]}"' RETURN
	security list-keychains -d user -s "$KC" "${keep[@]}"
	codesign --force --sign "$(fingerprint)" --keychain "$KC" --identifier "$IDENTIFIER" --timestamp=none "$app"
	codesign --verify --strict "$app"
}

case "${1:-}" in
	setup) setup ;;
	sign)
		[[ -n "${2:-}" ]] || { echo "usage: $0 sign <path/to/App.app>" >&2; exit 1; }
		sign "$2"
		;;
	info)
		[[ -f "$CERT" ]] || { echo "No certificate yet (run: $0 setup)"; exit 0; }
		openssl x509 -in "$CERT" -noout -subject -enddate
		echo "SHA-1: $(fingerprint)"
		;;
	*)
		echo "usage: $0 setup | sign <app> | info" >&2
		exit 1
		;;
esac
