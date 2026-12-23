.DEFAULT_GOAL := help

MISE ?= mise
ARGS ?=

TASKS := deps start typecheck typecheck-tsc lint format test e2e check \
	check-affected effect-source hooks-install hooks workflow-check

.PHONY: help $(TASKS)

help:
	@printf '%s\n' \
	  'suco commands (Make delegates to mise):' \
	  '  make deps           Install locked dependencies' \
	  '  make start          Run the application (forward options with ARGS="...")' \
	  '  make check          Run typecheck, lint, format check, and tests' \
	  '  make check-affected Run pre-commit check gate' \
	  '  make typecheck      Run Effect-aware tsrs typecheck' \
	  '  make typecheck-tsc  Run fallback Go-native tsc typecheck' \
	  '  make lint           Run Effect-aware Oxlint and Oxfmt check' \
	  '  make format         Format code with Oxfmt' \
	  '  make test           Run Bun tests' \
	  '  make e2e            Drive real processes in random orders with tear' \
	  '  make effect-source  Clone installed Effect-TS/effect tag into .local/effect' \
	  '  make hooks-install  Install prek pre-commit and commit-msg hooks' \
	  '  make hooks          Run all pre-commit hooks' \
	  '  make workflow-check Validate GitHub Actions workflows'

$(TASKS):
	@"$(MISE)" run "$@" -- $(ARGS)
