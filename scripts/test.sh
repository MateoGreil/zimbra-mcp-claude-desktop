#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

containers=(imap-mcp-dovecot imap-mcp-dovecot-limited imap-mcp-greenmail)
cleanup() {
  docker rm -f "${containers[@]}" >/dev/null 2>&1 || true
  rm -rf test/tls
}
trap cleanup EXIT
cleanup

mkdir -p test/tls
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
  -keyout test/tls/key.pem -out test/tls/cert.pem 2>/dev/null
openssl pkcs12 -export -in test/tls/cert.pem -inkey test/tls/key.pem \
  -out test/tls/greenmail.p12 -passout pass:changeit -name greenmail
chmod 644 test/tls/*

start_dovecot() {
  docker create --platform linux/amd64 --name "$1" -p "127.0.0.1:$3:993" dovecot/dovecot:2.3-latest >/dev/null
  docker cp -q test/tls "$1:/tls"
  docker cp -q "test/$2" "$1:/etc/dovecot/dovecot.conf"
  docker start "$1" >/dev/null
}
start_dovecot imap-mcp-dovecot dovecot.conf 10993
start_dovecot imap-mcp-dovecot-limited dovecot-limited.conf 11993

docker create --name imap-mcp-greenmail -p 127.0.0.1:13465:3465 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.auth.disabled -Dgreenmail.tls.keystore.file=/certs/greenmail.p12 -Dgreenmail.tls.keystore.password=changeit -Dgreenmail.tls.key.password=changeit' \
  greenmail/standalone:2.1.3 >/dev/null
docker cp -q test/tls imap-mcp-greenmail:/certs
docker start imap-mcp-greenmail >/dev/null

for port in 10993 11993 13465; do
  for attempt in $(seq 1 60); do
    session=$(sleep 1 | openssl s_client -connect "127.0.0.1:$port" 2>/dev/null || true)
    grep -qE '^(\* OK|220 )' <<<"$session" && break
    [[ $attempt == 60 ]] && { echo "Port $port never became ready" >&2; exit 1; }
    sleep 1
  done
done

npm run pack
node --test
