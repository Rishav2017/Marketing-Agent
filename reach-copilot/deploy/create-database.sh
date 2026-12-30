#!/bin/bash
# Creates the database and its users on a new, empty Postgres server. The Postgres image runs
# this once. Backups do not contain users, so a restore onto a new server depends on it too.
#   reach_owner  owns the tables; only migrations use it. Not a superuser.
#   reach_web    what the app logs in as. It can only switch to the two roles below.
#   reach_app, reach_system  the roles that row-level security is written for.
set -euo pipefail
: "${DB_OWNER_PASSWORD:?}" "${DB_APP_PASSWORD:?}"

psql --username postgres --set ON_ERROR_STOP=1 \
  --set owner_password="$DB_OWNER_PASSWORD" --set app_password="$DB_APP_PASSWORD" <<'SQL'
CREATE ROLE reach_app;
CREATE ROLE reach_system;
CREATE ROLE reach_owner LOGIN PASSWORD :'owner_password';
CREATE ROLE reach_web LOGIN NOINHERIT PASSWORD :'app_password';
GRANT reach_app, reach_system TO reach_owner, reach_web;
CREATE DATABASE reach OWNER reach_owner;
REVOKE ALL ON DATABASE reach FROM PUBLIC;
GRANT CONNECT ON DATABASE reach TO reach_web;
\connect reach
CREATE EXTENSION vector;
SQL
