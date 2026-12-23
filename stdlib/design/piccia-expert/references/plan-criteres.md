# Plan et critères

_Comment écrire un Plan qui peut être contrôlé : la grammaire des critères, la chasse aux
ambiguïtés, le pré-mortem, la baseline, les critères d'arrêt et la Definition of Ready. Règles P1–P9
(`referentiel.md` §2), vérifications `ST001`–`ST004`, `CR001`–`CR007`._

## 1. Ce que Plan produit, par mode

| Élément                                  |       Léger        |    Complet     |
| ---------------------------------------- | :----------------: | :------------: |
| Objectif observable                      |         ✔          |       ✔        |
| Critères vérifiables + contrôle + oracle |         ✔          |       ✔        |
| Périmètre / non-périmètre                |         ·          |       ✔        |
| Contraintes, dépendances, permissions    |         ·          |       ✔        |
| Invariants, limites, erreurs             |    si pertinent    |       ✔        |
| Baseline                                 |   si comparaison   |       ✔        |
| Critères d'arrêt (budget, seuil)         |         ·          |       ✔        |
| Risques et niveau de contrôle            | implicite (faible) |       ✔        |
| Pré-mortem                               |         ·          | risque ≥ moyen |

## 2. L'objectif : un résultat, pas une solution

L'objectif dit **pour qui** et **quel changement observable**, sans nommer de mécanisme. Test : si
l'on peut changer de technologie sans réécrire l'objectif, il est bien formulé.

| Mauvais                        | Bon                                                                 |
| ------------------------------ | ------------------------------------------------------------------- |
| « Migrer le cache vers Redis » | « La page panier s'affiche en < 300 ms au p95 sous 200 requêtes/s » |
| « Faire un budget »            | « Épargner 300 € par mois pendant 6 mois sans découvert »           |
| « Refaire le formulaire »      | « Un visiteur crée un compte en moins de 2 minutes, sans aide »     |

## 3. Grammaire des critères vérifiables

Un critère est vérifiable si deux personnes, appliquant le même contrôle au même résultat,
concluent la même chose. Cinq formes suffisent presque toujours — elles adaptent les motifs EARS
(Mavin et al., 2009) :

| Forme           | Motif                                                 | Exemple                                                             |
| --------------- | ----------------------------------------------------- | ------------------------------------------------------------------- |
| **Permanente**  | Le <système> <produit> <réponse>                      | Le sous-total est la somme entière, en centimes, de prix × quantité |
| **Événement**   | Quand <déclencheur>, le <système> <réponse>           | Quand la remise vaut 100 %, la livraison standard reste due         |
| **État**        | Tant que <état>, le <système> <réponse>               | Tant que la session est expirée, toute écriture est refusée         |
| **Indésirable** | Si <condition anormale>, alors le <système> <réponse> | Si le JSON est invalide, alors code 2, JSON d'erreur, stderr vide   |
| **Optionnelle** | Là où <option> est présente, le <système> <réponse>   | Là où `express` vaut vrai, 600 c s'ajoutent à la livraison          |

Côté métier, **Étant donné / Quand / Alors** (BDD) exprime les mêmes critères par des exemples
discriminants ; un bon exemple distingue deux interprétations plausibles de la règle (l'exemple
« 4 999 c après remise → livraison due » tranche « seuil avant ou après remise »).

Un énoncé qui ne rentre dans aucune forme cache souvent **deux exigences** ou **une précondition
manquante**. Le découper.

### Adjectifs interdits sans seuil

« rapide », « intuitif », « robuste », « performant », « simple », « convivial », « propre »,
« fonctionne », « correctement » ne sont pas des critères (`CR004`). Les convertir :

| Vague                | Vérifiable                                                            |
| -------------------- | --------------------------------------------------------------------- |
| Rapide               | p95 < 300 ms sur la charge de référence L-2026-10                     |
| Intuitif             | 4 utilisateurs sur 5 terminent le parcours sans aide en < 2 min       |
| Robuste              | Après coupure réseau de 30 s, reprise sans perte de données           |
| Le budget fonctionne | Dépenses ≤ revenus − 300 € chaque mois, constaté le 5 du mois suivant |

Si aucun seuil n'est défendable, écrire le critère comme **qualitatif explicite** (« revue par deux
lecteurs selon la grille G ») plutôt que de le maquiller en chiffre arbitraire.

## 4. L'oracle — d'où vient l'attendu

Chaque critère dit **où** se trouve la vérité : règle écrite (spec §, contrat, barème), calcul
indépendant, implémentation de référence, propriété, expert, baseline. Jamais « ce que retourne le
code » (`EV003`). Les sept familles d'oracles sont dans `control-preuves.md` §2.

## 5. Chasser les ambiguïtés

Avant tout code, passer chaque règle au crible :

1. **Ordre des opérations** — avant ou après remise ? taxe avant ou après livraison ?
2. **Frontières** — inclusive ou exclusive ? que se passe-t-il exactement à 50,00 € ?
3. **Arrondi et unité** — quel mode, à quel moment, quelle précision, quelle devise ?
4. **Valeurs extrêmes** — 0, 100 %, liste vide, un seul élément, maximum.
5. **Absence** — champ manquant, valeur nulle, valeur par défaut, compatibilité ascendante.
6. **Interaction** — deux règles qui s'appliquent ensemble (remise 100 % + seuil de gratuité).
7. **Temps** — fuseaux, changements d'heure, délais, ordre des événements.
8. **Acteur** — qui a le droit ? que voit celui qui n'a pas le droit ?
9. **Échec** — que doit-il se passer quand une dépendance échoue ?

Chaque réponse obtenue devient **une décision écrite et un oracle** ; chaque question sans réponse
est **signalée**, jamais tranchée en silence. Le cas panier a levé trois ambiguïtés en Plan (seuil,
arrondi, remise 100 %) : ce sont exactement ses trois tests les plus discriminants.

## 6. Pré-mortem

Pour un risque moyen ou plus, avant de lancer la réalisation (Klein, 2007) :

1. « Nous sommes à la date de fin. Le projet a échoué. »
2. Chacun écrit, seul, les raisons de l'échec — deux minutes, sans discussion.
3. On met en commun, on regroupe, on classe par probabilité × impact.
4. Pour les trois premières : un critère, un contrôle ou une décision de non-périmètre dans le Plan.

Le pré-mortem fait remonter ce que l'optimisme de planification masque. Il se trace comme une ligne
`Plan | avant` du journal.

## 7. Baseline

Dès qu'un critère compare (« ne régresse pas », « plus rapide que », « autant d'épargne que »), la
baseline est **mesurée et figée en Plan** : version, données, conditions. Une baseline reconstruite
après coup est suspecte : on la choisit inconsciemment pour flatter le résultat.

## 8. Critères d'arrêt

Écrits en Plan, pas découverts en cours de route :

- **Budget** — temps, argent, nombre de boucles (« au plus 3 itérations Improve »).
- **Seuil** — « gain < 5 % au-delà du bruit → arrêt ».
- **Risque** — « si la correction exige de toucher le schéma de base, retour à Plan ».
- **Valeur** — « si aucun utilisateur pilote ne l'utilise en 2 semaines, abandon de l'Add ».

## 9. Contrôler le Plan

| Question                                              | Si non                                         |
| ----------------------------------------------------- | ---------------------------------------------- |
| Chaque critère a-t-il un contrôle et un oracle ?      | Compléter (`CR001`, `CR002`)                   |
| Chaque critère tient-il dans une des cinq formes ?    | Découper ou préciser                           |
| Le non-périmètre exclut-il les extensions tentantes ? | Les écrire                                     |
| Les critères sont-ils contradictoires entre eux ?     | Arbitrage humain                               |
| Une hypothèse non écrite conditionne-t-elle le plan ? | L'écrire, la tester ou la signaler             |
| Les risques élevés ont-ils un contrôle du contrôle ?  | Prévoir mutation, revue indépendante (`MC001`) |
| Sait-on quand s'arrêter ?                             | Écrire les critères d'arrêt                    |

## 10. Definition of Ready

Un travail est prêt à entrer en Implement quand : l'objectif est observable ; les critères
essentiels ont contrôle et oracle ; les ambiguïtés essentielles sont tranchées ou explicitement
reportées ; la baseline existe si nécessaire ; les permissions et données sont disponibles ; les
contrôles qui ne pourront pas être exécutés sont connus d'avance. Ne pas en faire un formulaire :
en mode léger, c'est une phrase et un critère.
