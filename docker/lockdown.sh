#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Close the crit-isolated network on the GPU PC (run as root, after the network exists):
#
#   sudo docker/lockdown.sh            # nothing leaves the bridge; the host's own services are closed to it
#   sudo docker/lockdown.sh --adb      # the same, but the adb relay port (5037) on the host stays open
#   sudo docker/lockdown.sh --remove   # take the rules out again
#   sudo docker/lockdown.sh --status   # show them
#
# Why: with outbound NAT off nothing can open a connection out, but Docker still forwards
# packets from the bridge, so one-way packets could leave with a private source address; and
# the GPU PC's own services (anything listening on 0.0.0.0) are reachable on the bridge
# address. Two rules close both. Docker's own chain DOCKER-USER is the place Docker leaves for
# rules like these. iptables rules do not survive a reboot by themselves: install
# docker/crit-lockdown.service, which runs this after Docker starts and before the container.
set -euo pipefail

BRIDGE="${BRIDGE:-crit-isolated}"
ADB_PORT="${ADB_PORT:-5037}"
action="apply"
allow_adb=0
for arg in "$@"; do
  case "$arg" in
    --adb) allow_adb=1 ;;
    --remove) action="remove" ;;
    --status) action="status" ;;
    -h|--help) sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "lockdown: unknown option $arg" >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  echo "lockdown: run it as root (sudo $0 $*)" >&2
  exit 2
fi
if ! ip link show "$BRIDGE" >/dev/null 2>&1; then
  echo "lockdown: there is no $BRIDGE interface yet. Create the network first (docker/README.md, First start)." >&2
  exit 1
fi

# Each rule: chain + its arguments, tagged so --remove finds exactly these.
FORWARD_RULE=(DOCKER-USER -i "$BRIDGE" ! -o "$BRIDGE" -m comment --comment crit-lockdown -j DROP)
# New connections from the container to the host are dropped; replies on connections the host
# opened (Docker's port forward to the page) still pass, or the page would stop answering.
INPUT_DROP=(INPUT -i "$BRIDGE" -m conntrack ! --ctstate ESTABLISHED,RELATED -m comment --comment crit-lockdown -j DROP)
INPUT_ADB=(INPUT -i "$BRIDGE" -p tcp --dport "$ADB_PORT" -m comment --comment crit-lockdown -j ACCEPT)

have() { iptables -C "$@" 2>/dev/null; }
add() { have "$@" || iptables -I "$@"; }
del() { while have "$@"; do iptables -D "$@"; done; }

case "$action" in
  apply)
    iptables -L DOCKER-USER >/dev/null 2>&1 || { echo "lockdown: no DOCKER-USER chain; is Docker running?" >&2; exit 1; }
    add "${FORWARD_RULE[@]}"
    add "${INPUT_DROP[@]}"
    if [ "$allow_adb" -eq 1 ]; then
      del "${INPUT_ADB[@]}"
      iptables -I "${INPUT_ADB[@]}"      # in front of the drop
    else
      del "${INPUT_ADB[@]}"
    fi
    echo "lockdown: $BRIDGE can reach nothing outside itself; the host's services are closed to it" \
         "$( [ "$allow_adb" -eq 1 ] && echo "except tcp/$ADB_PORT (adb)" )."
    ;;
  remove)
    del "${FORWARD_RULE[@]}"
    del "${INPUT_ADB[@]}"
    del "${INPUT_DROP[@]}"
    echo "lockdown: rules removed."
    ;;
  status)
    iptables -S DOCKER-USER | grep crit-lockdown || echo "(no DOCKER-USER rule)"
    iptables -S INPUT | grep crit-lockdown || echo "(no INPUT rules)"
    ;;
esac
