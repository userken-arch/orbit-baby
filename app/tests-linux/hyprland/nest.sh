#!/usr/bin/env bash
exec env -u HYPRLAND_INSTANCE_SIGNATURE Hyprland -c "$(dirname "$0")/nest.conf" >"$(dirname "$0")/hypr.log" 2>&1
