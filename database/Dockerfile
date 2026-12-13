FROM postgres:15-alpine

LABEL maintainer="daggu1997"
LABEL description="Custom PostgreSQL image with schema, seed, and migrations"

# Stage every .sql file from the build context.
COPY *.sql /sql-src/

# Install the files into the init directory in dependency order.
# docker-entrypoint.sh runs /docker-entrypoint-initdb.d/* alphabetically, so
# the zero-padded prefixes generated here decide execution order.
# When you add a new .sql file, append it to the end of this list.
RUN set -eux; \
    mkdir -p /docker-entrypoint-initdb.d; \
    i=1; \
    for f in \
        schema.sql \
        seed.sql \
        fix_project_versions_owner.sql \
        migrate.sql \
        migrate_v5_columns.sql \
        migrate_v6.sql \
        migrate_v7.sql \
        migrate_v8_more_services.sql \
        migrate_v9_missing_services.sql \
        010_fix_template_validation.sql \
        011_phases_2_5_governance_collab_notifications.sql \
        012_security_hardening_c11_c13.sql \
        013_github_connections.sql \
        014_aws_session_token.sql \
        015_project_github_connections.sql \
        016_production_controls.sql \
        017_production_template_fixes.sql \
        018_all_aws_template_policies.sql \
        019_auth_session_revalidation.sql \
        020_default_admin_password_change.sql \
    ; do \
        cp "/sql-src/$f" "/docker-entrypoint-initdb.d/$(printf '%02d' "$i")-$f"; \
        i=$((i + 1)); \
    done; \
    rm -rf /sql-src

# Standalone HEALTHCHECK (docker-compose.yml already defines an equivalent
# check, which takes precedence there — this makes the image self-checking
# for anyone running it outside Compose, e.g. `docker run` or Kubernetes).
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=10 \
  CMD pg_isready -U "${POSTGRES_USER:-tfgen}" -d "${POSTGRES_DB:-terraform_generator}" || exit 1
