#!/bin/sh
set -eu
# Fresh bridge namespace only. Install policy before running the probe.
test "$(ls /sys/class/net | sort | tr '\n' ' ')" = "eth0 lo "
ip route get 192.0.2.1 | grep -q 'via .* dev eth0'
ip addr add 192.0.2.1/32 dev lo
ip -6 addr add 2001:db8::1/128 dev lo nodad
ip addr add 192.0.2.2/32 dev lo
ip addr add 169.254.169.254/32 dev lo
ip -6 addr add fd00:ec2::254/128 dev lo nodad
allowed=$1
shift
# Positive control for each synthetic on-link destination before filtering.
node -e 'require("./listeners.mjs").checkListeners()'
nft -f - <<EOF
table inet lab {
 chain output {
  type filter hook output priority -150; policy drop;
  ct state established,related accept
  ip daddr 127.0.0.11 meta l4proto { tcp, udp } th dport 53 accept
  ip daddr $allowed tcp dport 8080 accept
  ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3 } reject
  ip6 daddr != 2000::/3 reject
  ip6 daddr 2002::/16 reject
 }
 chain input {
  type filter hook input priority filter; policy drop;
  iifname lo accept
  ct state established,related accept
 }
}
EOF
for address in 192.0.2.2 "$@"; do
 case "$address" in
  *:*) nft add rule inet lab output ip6 daddr "$address" reject ;;
  *) nft add rule inet lab output ip daddr "$address" reject ;;
 esac
done
nft add rule inet lab output meta l4proto tcp accept
exec setpriv --reuid=1000 --regid=1000 --clear-groups --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs node probe.mjs network
