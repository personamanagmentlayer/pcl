# Triage d'un avis de vulnérabilité — un run gouverné, exécutable

Un avis de sécurité arrive sur une dépendance. **Ce projet est-il affecté, et
que faut-il faire ?** Deux personas répondent, une gate décide, et le coût est
connu avant que quoi que ce soit ne s'exécute.

Cet exemple existe pour montrer PCL là où il sert : pas « un LLM répond », mais
_un appel de modèle médié par des règles qu'un fichier déclare et qu'un
compilateur refuse si elles ne tiennent pas_.

---

## Lancer

```bash
# Sans clé, sans réseau, sans dépense : le modèle est scripté, tout le reste est réel.
npx tsx "examples/uses case/dependency-triage/triage.ts" --offline

# Avec ANTHROPIC_API_KEY et OPENAI_API_KEY (lues depuis .env à la racine).
npx tsx "examples/uses case/dependency-triage/triage.ts"

# Un autre avis.
npx tsx "examples/uses case/dependency-triage/triage.ts" \
  --advisory "examples/uses case/dependency-triage/fixtures/advisory-unaffected.json"

# La gate échoue puis l'escalade la rattrape (scripté, donc reproductible).
npx tsx "examples/uses case/dependency-triage/triage.ts" --offline-bad-verdict

# Sortie machine, et le détail d'un refus de contrat.
npx tsx "examples/uses case/dependency-triage/triage.ts" --json
TRIAGE_DEBUG=1 npx tsx "examples/uses case/dependency-triage/triage.ts"
```

Mesuré le 2026-10-10 sur cette machine, avis `PCL-DEMO-0001` (le nombre de
déclarations et d'avertissements est repris du run `--offline`, réexécuté le
2026-12-17 : la compilation ne dépend pas du mode ; le reste de cette
transcription — temps de réponse, identifiants de modèle — vient du run en
ligne d'origine et n'a pas été rejoué ici, faute de clé/réseau) :

```
compiled  4 declaration(s), 2 warning(s)

  workflow:started           Workflow "DependencyTriage" started
  persona:capability         Persona "Triager" capability "ManifestLookup": served (2ms)
  persona:response           Persona "Triager" responded in 1591ms  [openai gpt-4o-mini-2024-07-18]
  workflow:gate              Gate "affected" (triage.affected-package) pass
  persona:response           Persona "Remediator" responded in 2659ms  [anthropic claude-haiku-4-5-20251001]
  workflow:completed         Workflow "DependencyTriage" completed in 5583ms

model calls 2 · gate checks 1 · 5583ms
```

**Deux appels de modèle**, exactement ce que le fichier annonce. Et les deux
personas ont répondu depuis **deux fournisseurs différents** : ce n'est pas une
coïncidence, c'est le sujet de la section suivante.

---

## Les fichiers

| Fichier                 | Rôle                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dependency-triage.pcl` | **Tout ce qui est gouverné** : les deux personas, leurs contrats, leurs fournisseurs, les bornes, la gate, la politique d'échec, l'ordre des étapes. |
| `triage.ts`             | L'hôte : lit l'avis, compile, câble, lance, rend compte. Il ne décide rien de ce qui est dans le `.pcl`.                                             |
| `host/providers.ts`     | Les deux clients et la table de coûts déclarée par l'hôte.                                                                                           |
| `host/verifiers.ts`     | Les trois vérificateurs. **C'est ici que se trouve le code qui refuse.**                                                                             |
| `host/capabilities.ts`  | L'implémentation de `capability ManifestLookup`.                                                                                                     |
| `host/manifest.ts`      | Lecture du `package.json` et de `node_modules` du projet.                                                                                            |
| `host/json-answer.ts`   | Un seul lecteur d'« une réponse = un objet JSON », partagé par les vérificateurs et l'affichage.                                                     |
| `host/offline.ts`       | Deux sources scriptées, pour un run sans réseau.                                                                                                     |
| `host/advisory.ts`      | Lecture et validation de l'avis.                                                                                                                     |
| `check.ts`              | Compile le `.pcl` seul et liste ses diagnostics, sans clé.                                                                                           |
| `tsconfig.json`         | Typecheck strict de l'exemple — `tsx` n'en fait aucun.                                                                                               |
| `fixtures/*.json`       | Trois avis : affecté, non affecté, paquet non déclaré.                                                                                               |

La frontière est la leçon principale : **l'hôte détient les implémentations**
(clés, vérificateurs, handlers) et **le fichier détient les règles**. La
grammaire PCL n'a aucune syntaxe pour nommer du code — ce n'est pas une
convention de cet exemple, c'est une propriété du langage.

---

## Ce que l'exemple démontre, mécanisme par mécanisme

### 1. Deux fournisseurs, deux mécanismes différents (ADR-011)

```pcl
persona Triager   { providers { anthropic  openai  route: cost } }
persona Remediator{ providers { anthropic  openai  order: sequential  retries: 1 } }
```

- `route: cost` → **une** source répond, la plus petite `costPer1M` gagne,
  l'ordre de déclaration départage. La table vient de l'hôte
  (`host/providers.ts`) et dit ce qu'elle est : un **prix**, pas une mesure.
  Résultat observé : `openai gpt-4o-mini`.
- Chaîne de repli (ni `route` ni `fuse`) → la seconde source n'est appelée **que
  si** la première a échoué. Un appel, ou deux sur échec. Résultat observé :
  `anthropic claude-haiku-4-5`.

Le `.pcl` ne nomme **aucun modèle**. Changer de modèle, c'est éditer
`host/providers.ts`.

### 2. Une capacité déclarée, implémentée par l'hôte (ADR-013)

```pcl
capability ManifestLookup {
  input  { package: String }
  output { declared: Bool, range: String?, installed: String? }
}
```

Le modèle l'a réellement appelée (`persona:capability … served`). À
l'invocation, dans cet ordre : capacité déclarée par ce persona, permise par sa
politique d'outils, **arguments validés** — champ manquant, mauvais type et
champ non déclaré refusent, et `"3"` n'est pas `3` —, handler de l'hôte,
**résultat validé** contre `output`, puis injection dans
`<capability_result>` comme **donnée**. L'audit ne porte que des empreintes.

`max_capability_rounds: 2` ⇒ au plus 3 appels modèle pour ce persona. La borne
est dite dans le prompt système, sinon le modèle planifie une chaîne qu'il n'a
pas le droit de finir.

### 3. Un contrat vérifié par du code, pas par le modèle (ADR-005)

```pcl
verify { verdict: "triage.verdict-shape" }
constraints {
  "Answer with exactly one JSON object … package (string), affected (boolean), …" -> verdict
  "Call ManifestLookup before deciding whether this project is affected"
}
```

La flèche fait la différence : la première phrase est un **contrôle** — le
vérificateur refuse une sortie qui n'a pas la forme ; les suivantes sont des
**consignes**, et le prompt système le dit au lieu de les présenter comme des
règles. PCL ne transforme jamais une phrase en contrôle en la lisant.

### 4. Une gate : la preuve objective (ADR-003)

```pcl
gates { affected: "triage.affected-package" }
steps: Triager -> gate(affected) -> Remediator
```

Ce vérificateur **recalcule** depuis les fichiers du projet : le paquet est-il
déclaré, quelle version est installée, cette version tombe-t-elle dans la plage
vulnérable (arithmétique semver du dépôt, `src/build/semver-range.ts`). Un
verdict qui contredit le manifeste est refusé, et aucun verdict bien formé ne
peut y échapper.

**L'avis vient de la fermeture de l'hôte, pas du sujet** : un modèle qui aurait
réécrit la plage vulnérable corrigerait sa propre copie. C'est la raison
d'exister d'une gate plutôt que d'un persona relecteur de plus.

### 5. L'échec, déclaré et borné

```pcl
retry: { count: 2, delay: 1s, backoff: exponential, maxDelay: 10s }
on_failure: escalate(Triager, 1)
timeout: 5m
when: !isEmpty(input)
```

`--offline-bad-verdict` scripte un premier verdict faux et montre la séquence
réelle :

```
workflow:gate         Gate "affected" (triage.affected-package) fail
workflow:escalation   Escalating failed step to "Triager" (round 1/1)
persona:response      Persona "Triager" responded
workflow:gate         Gate "affected" (triage.affected-package) pass
```

Un `retry` ne rattrape **jamais** une gate — seule l'escalade peut, et la gate
est **re-vérifiée** : un diagnostic manipulé ne fait pas passer une gate. Si
l'escalade échoue aussi, le run échoue : **fail-closed**, jamais une réponse
dégradée.

### 6. Refus avant exécution

Supprimez une ligne de la table de coûts et relancez :

```
load refused: Persona "Triager" routes by cost, and the host supplied no
costPer1M (USD per 1M output tokens) for "anthropic". Pass it as
createRuntime({ providerMetrics: new Map([["anthropic", { costPer1M: … }]]) }).
A provider with no metric is not a provider with a metric of zero, so the
route is refused rather than decided by whoever happens to have data.
```

Mesuré le 2026-12-17 en retirant la ligne `anthropic` de `PROVIDER_METRICS`
(`host/providers.ts`) : le message ne nomme que **le** fournisseur manquant,
pas les deux — retirer les deux lignes nommerait les deux.

Zéro appel de modèle. Même chose pour un vérificateur non enregistré, une
capacité sans handler, un fournisseur non mappé, un vocabulaire invalide.

---

## Trois choix explicites, et pourquoi

Un exemple qui cache ses compromis enseigne le mauvais réflexe.

**1. La forme attendue est déclarée dans le `.pcl`, pas dans le prompt de
l'hôte.** Première version : le schéma JSON était dans `advisoryPrompt()`. Le
Remediator ne l'a jamais vu — son entrée est la sortie du Triager — et a répondu
avec un schéma inventé (`remediation_plan`, objets imbriqués), refusé deux fois,
run échoué. La forme appartient à la déclaration du persona qui doit la
produire : c'est de là qu'elle atteint le prompt système, y compris sur un tour
d'escalade ou de régénération.

**2. Une tolérance, nommée : le bloc de code encadrant.** Le vérificateur
accepte l'objet enveloppé dans **exactement un** fence couvrant toute la
réponse. C'est une convention de transport des modèles de chat, pas une
propriété de gouvernance : ce que l'hôte exige, c'est un objet avec exactement
les clés déclarées, et ça reste strict (pas de prose, pas de second objet, pas de
clé inconnue, aucune coercition). Rien ne va chercher un fragment qui _ressemble_
à du JSON dans de la prose. La ligne est dans `host/json-answer.ts`.

**3. `on_violation: regenerate(N)` ne remplace pas une bonne déclaration.**
Vérifié dans le code (`src/runtime/index.ts`, boucle de contrat) : la
régénération **ré-échantillonne la requête identique** et ne dit jamais au
modèle pourquoi il a été refusé. Elle sert donc contre le non-déterminisme, pas
contre un modèle qui se trompe systématiquement — à `temperature: 0.0`, elle
reproduit le même refus. C'est ce qui a été observé ici avant le correctif (1).

---

## Un piège désormais refusé à la compilation

Combiner `providers { }` et `tier:` sur un même persona **ne compile plus** :
`E_SEMANTIC_046` refuse le fichier, parent comme enfant inclus si l'un des deux
vient de l'héritage. La raison mesurée : la chaîne ou la route l'emportait
comme fournisseur, mais le **modèle** continuait de venir de
`tierModels[tier].model` — une route vers OpenAI recevait alors un identifiant
de modèle Anthropic, qui n'a jamais été le sien, et le vendeur répondait par une
erreur de modèle inconnu trois couches plus bas. Et quelle que soit l'origine
d'un identifiant de modèle, le runtime refuse
désormais tout appel où le fournisseur résolu n'est pas celui qui possède ce
modèle (`ModelNotOwnedError`, levée avant que la requête ne parte).

Aucun des deux personas d'ici ne déclare de `tier`, et c'est toujours
délibéré : chaque source utilise son propre modèle par défaut, défini dans
`host/providers.ts`.

---

## Vérifier l'exemple

```bash
# Le fichier compile (0 erreur ; 3 avertissements voulus, expliqués en commentaire)
npx tsx "examples/uses case/dependency-triage/check.ts"

# Le TypeScript de l'exemple typecheck en mode strict
npx tsc -p "examples/uses case/dependency-triage/tsconfig.json"
```

Les trois avis passent hors ligne et en réel ; l'escalade a été observée via
`--offline-bad-verdict`. Les chiffres de ce README datent du **2026-10-10** :
un chiffre sans sa date est invérifiable, remesurez avant de le citer.

## Ce que cet exemple ne prouve pas

- **Aucune conformité** n'est revendiquée (ni ARAL, ni OWASP, ni réglementaire).
  Un mécanisme démontré n'est pas un profil satisfait.
- Les prix de `host/providers.ts` sont des **chiffres déclarés par l'hôte**,
  jamais mesurés. `route: cost` choisit selon cette table, pas selon la réalité
  de votre facture.
- Le budget de tokens refuse sur un **pire cas estimé** par `countTokens`, une
  approximation : un budget peut être dépassé de l'imprécision d'**une**
  estimation.
- Les trois avis de `fixtures/` sont **fictifs**, écrits pour cet exemple. Ce ne
  sont pas de vrais CVE et ils ne décrivent aucune vulnérabilité réelle de
  `semver`.
