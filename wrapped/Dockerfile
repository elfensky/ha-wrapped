# This image is not published yet, so Supervisor cannot build the app.
FROM ghcr.io/elfensky/ha-wrapped:0.1.0
# Supervisor makes /data as root, and so does each restore. The container starts as root only to give
# this folder to user 1000. With -h, a link in it never changes a file outside.
USER 0:0
CMD ["sh", "-c", "chown -Rh 1000:1000 /data && exec setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs node server.mjs"]
