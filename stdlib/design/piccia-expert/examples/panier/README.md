# Exemple exécutable — calculateur de panier

Le cycle PICCIA complet, de Plan à Stop, sur un cas où l'arrondi et les seuils coûtent de l'argent.
Le dossier [`PICCIA.md`](PICCIA.md) est le compte rendu ; les fichiers Python sont la preuve.

| Fichier              | Rôle                                                                            |
| -------------------- | ------------------------------------------------------------------------------- |
| `cart_final.py`      | V4 : centimes entiers, `Decimal` + `ROUND_HALF_UP`, erreurs JSON, express       |
| `test_final_unit.py` | 19 tests : calcul, validation, express, propriétés sur 500 paniers              |
| `test_final_e2e.py`  | 6 tests en sous-processus réel : stdin, stdout, stderr, code de sortie          |
| `mutants.py`         | Control du Control : 4 fautes ciblées, chacune doit être tuée par une assertion |
| `PICCIA.md`          | Dossier audité par `scripts/audit_piccia.py` (0 constatation)                   |

## Rejouer les preuves

```bash
python -m unittest -v test_final_unit.py test_final_e2e.py   # attendu : Ran 25 tests … OK
python mutants.py                                             # attendu : 4/4 mutants détectés par une assertion
python ../../scripts/audit_piccia.py PICCIA.md --fail-on warn # attendu : 0 erreur, 0 avertissement
```

Bibliothèque standard uniquement, Python ≥ 3.8.

## Ce que l'exemple montre — et ce qu'il ne montre pas

- Control a servi à six moments différents : pendant Plan (3 ambiguïtés levées), pendant Implement
  (3 défauts du prototype), après Correct (conformité), pendant le contrôle continu (traceback CLI
  → Improve), après Add (compatibilité), et sur Control lui-même (mutation).
- **Leçon de méta-contrôle réelle.** La première version du mutant « arrondi inférieur » remplaçait
  `ROUND_HALF_UP` par `ROUND_DOWN` sans l'importer : la suite échouait par `NameError`, pas par une
  assertion. Le mutant semblait « tué » ; il ne prouvait rien. `mutants.py` distingue désormais un
  mutant tué par une assertion d'un mutant tué par un crash. Un instrument de contrôle se contrôle.
- Aucune observation d'utilisateur réel : la valeur n'est pas démontrée (critère O-01 « non vérifié »).
  La décision est d'arrêter le prototype, ce qui est une issue PICCIA légitime.
