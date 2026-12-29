#!/usr/bin/env bash
# Builds both images from the code in this folder, one at a time, named after its commit.
#   REACH_VERSION  another name for them
#   BUILD_OPTIONS  for docker build, such as --pull
set -euo pipefail
cd "$(dirname "$0")/.."
version=${REACH_VERSION:-$(git rev-parse --short HEAD)}
# shellcheck disable=SC2086
docker build ${BUILD_OPTIONS:-} --tag "reach-copilot:$version" .
# shellcheck disable=SC2086
docker build ${BUILD_OPTIONS:-} --tag "reach-copilot-frontend:$version" frontend
echo
echo "Built. To run it, put this in deploy/.env:  REACH_VERSION=$version"
