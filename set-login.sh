#!/bin/bash
# Saves the media server sign-in on the TV. The password is typed here, never shown,
# and stored only on the TV in a file that only its system user can read.
TV=${TV:?Set TV to the TV address}; KEY=${TV_KEY:?Set TV_KEY to your SSH key file}; KH=${TV_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}
HOST=${SMB_HOST:?Set SMB_HOST to the media server address}; SHARE=${SMB_SHARE:?Set SMB_SHARE to the shared folder name}
echo "Media server: $HOST, shared folder: $SHARE"
read -r -p "User name [admin]: " user; user=${user:-admin}
read -r -s -p "Password for the media server (hidden): " pass; echo
printf '%s\n%s\n' "$user" "$pass" | /usr/bin/python3 -I -c '
import sys, json
u, p = sys.stdin.read().split("\n")[:2]
print(json.dumps({"host": sys.argv[1], "share": sys.argv[2], "user": u, "pass": p}))' "$HOST" "$SHARE" |
ssh -o BatchMode=yes -o ConnectTimeout=8 -o LogLevel=ERROR -o HostKeyAlias=lgtv -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="\"$KH\"" -i "$KEY" "root@$TV" \
  'umask 077; mkdir -p /var/lib/homeplayer && cat > /var/lib/homeplayer/config.json' &&
echo "SAVED ON THE TV" || echo "COULD NOT SAVE - is the TV on?"
unset pass
