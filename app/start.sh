#!/bin/sh
# Starts the streaming service if it isn't running, and prints its private access code.
D=$(cd "$(dirname "$0")" && pwd); H=/var/lib/homeplayer; umask 077; mkdir -p $H
[ -s $H/token ] || head -c 18 /dev/urandom | md5sum | cut -c1-32 > $H/token
T=$(cat $H/token)
if ! curl -s -m 2 "http://127.0.0.1:8642/api/status?k=$T" | grep -q '"ok":true'; then
  [ -f $H/pid ] && grep -q server.js /proc/$(cat $H/pid)/cmdline 2>/dev/null && kill $(cat $H/pid) && sleep 1
  cd $D/service && UV_THREADPOOL_SIZE=2 setsid nice -n 5 node --expose-gc --max-old-space-size=40 server.js "$T" > /tmp/homeplayer.log 2>&1 < /dev/null &
  echo $! > $H/pid
  i=0; while [ $i -lt 60 ]; do i=$((i+1)); curl -s -m 1 "http://127.0.0.1:8642/api/status?k=$T" | grep -q '"ok":true' && break; usleep 200000 2>/dev/null || sleep 1; done
fi
echo "$T"
