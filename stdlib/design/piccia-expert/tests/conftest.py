"""Les arbres `tests/fixtures/` et `examples/` sont des ENTRÉES du harnais.

Certains sont volontairement défectueux : pytest ne doit jamais les collecter comme ses propres
tests. Les tests exécutables de l'exemple se lancent depuis leur répertoire (voir son README).
"""

from pathlib import Path

collect_ignore = [str(Path(__file__).parent / "fixtures")]
collect_ignore_glob = ["fixtures/*"]
