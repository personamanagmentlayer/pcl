# language: fr
# Un scénario exprime une RÈGLE du domaine par un exemple discriminant, pas une suite de clics.
# Chaque scénario porte l'ID du critère qu'il contrôle.

Fonctionnalité: <règle métier>
  Pour <bénéficiaire>
  Afin de <résultat observable>

  Contexte:
    Étant donné <état commun à tous les scénarios>

  @F-01
  Scénario: <exemple nominal qui illustre la règle>
    Étant donné <état initial>
    Quand <action>
    Alors <résultat attendu issu de la règle — pas de la sortie du code>
    Et <invariant ou effet de bord contrôlé>

  @L-01
  Scénario: <exemple à la frontière, qui tranche une ambiguïté>
    Étant donné <valeur exactement au seuil>
    Quand <action>
    Alors <comportement décidé en Plan>

  @E-01
  Scénario: <entrée invalide>
    Étant donné <entrée invalide>
    Quand <action>
    Alors <erreur typée>
    Et <aucun effet de bord>

  @F-02
  Plan du scénario: <même règle, plusieurs exemples>
    Étant donné <paramètre> vaut <entrée>
    Quand <action>
    Alors le résultat vaut <attendu>

    Exemples:
      | entrée | attendu | source de l'attendu |
      |        |         |                     |
