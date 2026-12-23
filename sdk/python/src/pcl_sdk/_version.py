"""The SDK's version: in lockstep with the engine it embeds (ADR-073 D7).

``pcl-sdk==X.Y.Z`` embeds exactly ``@pcl/sdk@X.Y.Z``. A fix of the Python side
alone is ``X.Y.Z.postN``; the engine version it must find in its manifest is the
part before ``.post``. ``tests/test_packaging.py`` pins this value to
``pyproject.toml`` and to the root ``package.json``.
"""

__version__ = "27.1.0"
