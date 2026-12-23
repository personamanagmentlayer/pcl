# Hooks PICCIA pour un agent de coding

Les règles écrites (`piccia-rules.AGENTS.md`) sont des conseils ; ces deux hooks sont
l'application. Ils transforment deux invariants en portes déterministes :

| Hook       | Script                        | Invariant                        | Effet                                                                                   |
| ---------- | ----------------------------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| PreToolUse | `hooks/piccia_guard_tests.py` | INV4, défense n° 2 (`agents.md`) | Refuse d'écrire tests, fixtures, snapshots, scénarios hors phase `plan` ou `dispositif` |
| Stop       | `hooks/piccia_stop_gate.py`   | INV6, G6                         | Empêche de finir le tour si l'audit du dossier ou la vérification du projet échoue      |

## Installation

1. Copier `assets/hooks/*.py` dans `.claude/hooks/` du projet.
2. Fusionner `piccia-hooks.settings.json` dans `.claude/settings.json` (ne pas écraser les hooks
   existants : ajouter les entrées aux tableaux).
3. Optionnel : `echo "pytest -q" > .piccia/verify` — la vérification exécutable du projet.
4. Pendant le Plan : `echo plan > .piccia/phase` ; au passage en réalisation : `echo implement > .piccia/phase`.
5. Si le skill n'est pas sous `.claude/skills/piccia-expert/`, définir `PICCIA_AUDIT` vers
   `scripts/audit_piccia.py`.

Sans `.piccia/phase`, le garde ne bloque rien ; sans `PICCIA.md` ni `.piccia/verify`, la porte de fin
ne bloque rien : l'adoption peut être progressive.

## Comportement

- **Code 2 + stderr** bloque l'action et renvoie le message à l'agent, qui continue à travailler.
- La porte de fin peut bloquer plusieurs tours d'affilée ; l'outil finit par laisser l'agent
  s'arrêter après une série de blocages consécutifs — si cela arrive, la preuve n'est pas faite et
  le compte rendu doit le dire.
- Adapter `PICCIA_TEST_PATTERNS` (expression régulière) aux conventions du dépôt.

## Limites

- Le garde se fonde sur les chemins : un test écrit dans un fichier au nom non conventionnel passe.
  Compléter par le contrôle `git diff <commit-tests> -- tests/` en revue.
- La porte de fin vérifie la **forme** du dossier et le résultat d'une commande ; elle ne juge pas
  la justesse des critères ni des oracles (SKILL.md §13).
