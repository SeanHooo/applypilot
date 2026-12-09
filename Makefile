.PHONY: backend-install backend-dev test eval frontend-install frontend-dev dev

backend-install:
	cd backend && uv sync

backend-dev:
	cd backend && uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

test:
	cd backend && uv run pytest

eval:
	cd backend && uv run python evals/run_eval.py

frontend-install:
	cd frontend && pnpm install

frontend-dev:
	cd frontend && pnpm dev

# Two processes; run in separate terminals for readable logs.
dev:
	@echo "Run 'make backend-dev' and 'make frontend-dev' in two terminals."
