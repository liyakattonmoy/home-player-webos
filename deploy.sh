#!/bin/bash
# Copies the player to the TV. Usage: deploy.sh
cd "$(dirname "$0")" || exit 1
TV=${TV:?Set TV to the TV address}; KEY=${TV_KEY:?Set TV_KEY to your SSH key file}; KH=${TV_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}; D=/var/lib/homeplayer/app
S=$(mktemp -d); mkdir -p "$S/service"; cp app/* "$S/"; cp service/*.js "$S/service/"
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --uid 0 --gid 0 -C "$S" -cf - . | ssh -o BatchMode=yes -o ConnectTimeout=8 -o LogLevel=ERROR -o HostKeyAlias=lgtv -o StrictHostKeyChecking=yes -o UserKnownHostsFile="\"$KH\"" -i "$KEY" root@$TV "umask 077; mkdir -p /var/lib/homeplayer; umask 022; chmod 755 /var/lib/homeplayer; mkdir -p $D && cd $D && { [ -f ../pid ] && grep -q server.js /proc/\$(cat ../pid)/cmdline 2>/dev/null && kill \$(cat ../pid); true; } && tar xmf - && chmod -R a+rX . && chmod 755 start.sh && sync && du -sk . && ls"
