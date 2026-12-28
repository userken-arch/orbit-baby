#!/bin/sh
# ACP stand-in for a relocated installation with only this program on PATH.
# The Rust sender places the numeric request id before params.
set -eu
reply() { printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$1" "$2"; }
while IFS= read -r request; do
    id=${request#*\"id\":}
    id=${id%%,*}
    case "$request" in
        *'"method":"initialize"'*)
            reply "$id" '{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}' ;;
        *'"method":"session/new"'*)
            echo new >> "$HOME/agent.log"
            reply "$id" '{"sessionId":"saved"}' ;;
        *'"method":"session/load"'*'"sessionId":"saved"'*)
            echo load >> "$HOME/agent.log"
            reply "$id" '{}' ;;
        *'"method":"session/prompt"'*'"text":"review"'*)
            echo review >> "$HOME/agent.log"
            turn=$id
            echo '{"jsonrpc":"2.0","id":123,"method":"session/request_permission","params":{"sessionId":"saved","toolCall":{"toolCallId":"build","kind":"execute","rawInput":{"command":"build fixture"}},"options":[{"kind":"allow_once","optionId":"yes"},{"kind":"reject_once","optionId":"no"}]}}' ;;
        *'"optionId":"no"'*)
            echo refused >> "$HOME/agent.log"
            reply "$turn" '{"stopReason":"cancelled"}' ;;
        *'"method":"session/prompt"'*'"text":"continue"'*)
            echo continue >> "$HOME/agent.log"
            echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"saved","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"resumed"}}}}'
            reply "$id" '{"stopReason":"end_turn"}' ;;
        *) echo unexpected >> "$HOME/agent.log"; exit 1 ;;
    esac
done
