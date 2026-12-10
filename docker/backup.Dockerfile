# Nightly database backup (plan 10.5): pg_dump -Fc to the private bucket under backups/, then a heartbeat ping.
FROM postgres:16-alpine
RUN apk add --no-cache aws-cli curl tzdata
COPY docker/backup.sh /usr/local/bin/backup.sh
RUN chmod 755 /usr/local/bin/backup.sh
USER postgres
CMD ["/usr/local/bin/backup.sh"]
