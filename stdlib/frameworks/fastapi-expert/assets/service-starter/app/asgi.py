"""Process entry point, referenced by [tool.fastapi] in pyproject.toml: `fastapi run` / `fastapi dev`.

The only module with process-global side effects (logging). Tests import app.main.create_app instead.
"""
from app.main import create_app
from app.observability import configure_logging
from app.settings import Settings

settings = Settings()
configure_logging(settings.log_level)
app = create_app(settings)
