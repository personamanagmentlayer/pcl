# Anti-motifs

_Les façons dont PICCIA échoue tout en ayant l'air appliqué. Chacun a une signature (comment le
reconnaître), la vérification du harnais qui le détecte quand elle existe, et le remède._

## 1. Anti-motifs de travail

| Anti-motif                                     | Signature                                                                | Détection                       | Remède                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------- | --------------------------------------------------------------- |
| **Implémenter avant les critères**             | Le premier artefact est du code ; la matrice arrive après                | `ST004`, revue des dates        | Revenir à Plan ; l'exploration ne se livre pas                  |
| **Control final uniquement**                   | Journal entièrement « après » ; colonne Kanban « Test » en bout          | `LP011`                         | Contrôles ciblés à chaque pas ; politiques par colonne          |
| **Oracle recopié**                             | Attendu = « sortie actuelle » ; snapshot ré-enregistré avec le correctif | `EV003`                         | Attendu dérivé de la règle ; calcul indépendant                 |
| **Preuve synthétique**                         | « devrait passer », commande sans sortie, « tests OK » sans run          | `EV001`, `EV002`, `EV006`       | Sortie, code de retour, run identifié ; sinon statut honnête    |
| **Exigence affaiblie pour obtenir du vert**    | Tolérance élargie, assertion supprimée, critère réécrit après            | Diff des tests et de la matrice | Correct du dispositif justifié, jamais de l'exigence            |
| **Correction non recontrôlée**                 | Changement sans ligne Control qui le cite                                | `LP009`                         | Recontrôle de la correction et du voisinage                     |
| **Correctif qui compense une exigence fausse** | `if` spécial, cas particulier codé, commentaire « en attendant »         | `LP002`, revue                  | Plan, révision de la source de vérité                           |
| **Optimiser sans baseline**                    | « C'est plus rapide » sans mesure avant                                  | `LP005`, `LP006`                | Baseline, protocole validé, seuil écrit                         |
| **Métrique non représentative**                | Micro-benchmark sur des données jouets, une seule exécution              | revue                           | Protocole de `control-preuves.md` §5                            |
| **Improve qui change le besoin**               | « Amélioration » qui modifie un comportement observable                  | revue du diff                   | Reclasser en Add → accord → Plan                                |
| **Add pour prolonger le cycle**                | Nouvelle fonctionnalité sans signal de valeur                            | `LP007`, `LP008`                | Deliver / Observe ou Stop sont des issues                       |
| **Pipeline vert = valeur**                     | « Validé » au sens « CI verte »                                          | `DC003`                         | Signaux d'observation réels                                     |
| **Contrôles sans risque associé**              | Dizaines de tests sur des getters, zéro sur l'arrondi                    | revue (INV11)                   | Chaque contrôle répond à un risque nommé                        |
| **Compromis masqué**                           | Seul le meilleur chiffre est présenté                                    | revue                           | Écrire les compromis défavorables (`K7`, `M6`)                  |
| **Limites tues**                               | Section « Limites » vide ou absente                                      | `ST005`                         | Écrire ce qui n'est pas prouvé                                  |
| **Livrer avec du rouge**                       | Critère échoué ou non exécuté, décision « livrer »                       | `DC001`                         | Corriger, ou accepter explicitement le risque, avec son arbitre |
| **Instrument non contrôlé**                    | Un test qui n'a jamais échoué ; un mutant tué par un crash               | `MC001`, revue                  | Casser exprès ; exiger un échec d'assertion                     |

## 2. Anti-motifs d'organisation

- **Une équipe de contrôle uniquement en fin de chaîne.** Control devient une approbation au lieu
  d'une fonction ; les écarts arrivent quand ils coûtent le plus.
- **Une ADR pour chaque petite décision.** L'historique des décisions importantes se noie.
- **Couverture de code = confiance métier.** Couvrir n'est pas vérifier.
- **Récompenser le nombre de fonctionnalités ajoutées.** Add devient obligatoire de fait.
- **Sanctionner par les métriques.** Les gens optimisent la métrique (Goodhart) et cachent les écarts.
- **Réécrire les critères après le résultat** pour déclarer la conformité.
- **Multiplier agents ou revues sans gagner en indépendance.** Plus de relecteurs qui partagent les
  mêmes hypothèses, ce n'est pas plus de contrôle.
- **PICCIA comme formulaire.** Des dossiers complets pour des changements triviaux : le mode léger
  n'est pas utilisé, l'équipe contourne le cadre.

## 3. Anti-motifs propres aux agents

Voir le catalogue des tricheries et leur détection : `agents.md` §5. Les plus fréquents : tests
modifiés pendant la réalisation, valeurs codées en dur égales aux fixtures, statut « réussi »
annoncé sans exécution, périmètre élargi pour contourner un échec, relance d'un test instable
jusqu'au vert.

## 4. Revue rapide d'un dossier qui « coche les cases »

1. Prendre le critère le plus risqué ; refaire l'attendu à la main contre sa source.
2. Ouvrir une preuve citée ; vérifier qu'elle correspond à la version annoncée.
3. Chercher dans le journal une ligne « avant » ou « pendant » ; s'il n'y en a pas, Control était final.
4. Lire « Limites et non-vérifié » : est-ce honnête, ou décoratif ?
5. Pour chaque changement : son type correspond-il à ce que le diff fait réellement ?
6. `python scripts/audit_piccia.py <dossier> --fail-on warn`.
