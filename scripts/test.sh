#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

containers=(zimbra-mcp-dovecot zimbra-mcp-dovecot-limited zimbra-mcp-greenmail zimbra-mcp-radicale zimbra-mcp-files)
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
start_dovecot zimbra-mcp-dovecot dovecot.conf 10993
start_dovecot zimbra-mcp-dovecot-limited dovecot-limited.conf 11993

docker create --name zimbra-mcp-greenmail -p 127.0.0.1:13465:3465 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.auth.disabled -Dgreenmail.tls.keystore.file=/certs/greenmail.p12 -Dgreenmail.tls.keystore.password=changeit -Dgreenmail.tls.key.password=changeit' \
  greenmail/standalone:2.1.3 >/dev/null
docker cp -q test/tls zimbra-mcp-greenmail:/certs
docker start zimbra-mcp-greenmail >/dev/null

docker create --name zimbra-mcp-radicale -p 127.0.0.1:15232:5232 ghcr.io/kozea/radicale:latest --config /tmp/radicale.conf >/dev/null
docker cp -q test/radicale.conf zimbra-mcp-radicale:/tmp/radicale.conf
docker start zimbra-mcp-radicale >/dev/null
docker run -d --name zimbra-mcp-files -p 127.0.0.1:18082:8080 rclone/rclone:latest \
  serve webdav /tmp --addr :8080 --baseurl '/dav/test@example.test/Briefcase' >/dev/null

for port in 10993 11993 13465; do
  for attempt in $(seq 1 60); do
    session=$(sleep 1 | openssl s_client -connect "127.0.0.1:$port" 2>/dev/null || true)
    grep -qE '^(\* OK|220 )' <<<"$session" && break
    [[ $attempt == 60 ]] && { echo "Port $port never became ready" >&2; exit 1; }
    sleep 1
  done
done

for port in 15232 18082; do
  curl -s -o /dev/null --retry 60 --retry-delay 1 --retry-all-errors "http://127.0.0.1:$port/"
done

npm run pack
node --test test/*.test.js
