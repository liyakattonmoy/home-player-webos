#!/bin/bash
# Installs Home Player on the TV: files, app link and the same messaging permissions a normal install creates.
cd "$(dirname "$0")" && ./deploy.sh || exit 1
TV=${TV:?Set TV to the TV address}; KEY=${TV_KEY:?Set TV_KEY to your SSH key file}; KH=${TV_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}
ssh -o BatchMode=yes -o ConnectTimeout=8 -o LogLevel=ERROR -o HostKeyAlias=lgtv -o StrictHostKeyChecking=yes -o UserKnownHostsFile="\"$KH\"" -i "$KEY" root@$TV 'sh -s' <<'T'
I=com.homeplayer.tv; L=/var/luna-service2-dev; A=/media/developer/apps/usr/palm/applications/$I
[ -e $A ] || ln -s /var/lib/homeplayer/app $A
printf '{"%s-*":["public"]}\n' $I > $L/client-permissions.d/$I.app.json
printf '{"appId":"%s","type":"regular","allowedNames":["%s-*"],"permissions":[{"service":"%s-*","outbound":["*"]}]}\n' $I $I $I > $L/roles.d/$I.app.json
printf '{"id":"%s","clientPermissionFiles":["%s/client-permissions.d/%s.app.json"],"roleFiles":["%s/roles.d/%s.app.json"],"version":"1.0.0"}\n' $I $L $I $L $I > $L/manifests.d/$I.json
ls-control scan-services && echo "permissions registered"
T
