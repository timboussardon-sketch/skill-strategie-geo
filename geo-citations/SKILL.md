---
name: geo-citations
description: Préparer un relevé de visibilité IA sur les questions des acheteurs, collecter les réponses avec les comptes API de l’utilisateur et mesurer les citations et mentions par moteur.
---

# Mesurer les citations IA

Utiliser Node.js 22 ou supérieur. Exécuter les commandes avec le script de ce skill. Conserver la configuration de mission et les résultats dans un dossier privé de l’utilisateur hors du dépôt. Les API mesurent la surface interrogée, qui peut différer de l’interface grand public.

1. Partir des questions exactes fournies ou validées par l’utilisateur, des domaines cibles et des variantes du nom. Adapter le [fichier d’exemple](exemple.json). Dans `models`, choisir explicitement les moteurs et modèles disponibles sur ses comptes. Prévoir 30 répétitions par question et moteur pour le protocole standard. Signaler toute couverture inférieure.
2. Depuis le dossier du skill, exécuter `node scripts/releve.mjs plan /chemin/config.json`. Le plan fonctionne hors ligne sans identifiant. Présenter les modèles, les questions, le nombre d’appels, le tarif applicable ou l’incertitude sur le prix. Attendre l’accord explicite sur la dépense et le périmètre.
3. L’utilisateur configure lui-même, en local via son gestionnaire de secrets, les variables des seuls fournisseurs choisis. Utiliser exclusivement ses propres clés. Ne jamais demander leur valeur dans un chat, lire un autre projet pour les retrouver, afficher l’environnement, coller une clé dans une commande ou l’enregistrer dans un fichier du skill. Le lanceur lit uniquement les variables dédiées et envoie chaque clé au fournisseur correspondant.

| Moteur | Variable personnelle |
|---|---|
| openai | GEO_CITATIONS_OPENAI_API_KEY |
| gemini | GEO_CITATIONS_GEMINI_API_KEY |
| perplexity | GEO_CITATIONS_PERPLEXITY_API_KEY |
| claude | GEO_CITATIONS_ANTHROPIC_API_KEY |

4. Après accord, exécuter `node scripts/releve.mjs collecte /chemin/config.json /chemin/releve.jsonl N`, où N est le nombre exact d’appels approuvé. Utiliser un nouveau fichier de sortie. Un échec arrête la collecte et conserve les essais déjà effectués. Examiner le rapport partiel avant de proposer une nouvelle dépense.
5. Exécuter `node scripts/releve.mjs rapport /chemin/releve.jsonl`. Rendre les effectifs par question, moteur et modèle, les erreurs et les dénominateurs évaluables. Une mention est la présence du nom dans le texte. Une citation est un domaine cible reconnu dans les sources. Les URL de redirection Gemini dont la destination est inconnue restent indéterminées. Lire le texte avant de qualifier une recommandation et citer le passage. Pour une évolution, comparer les mêmes questions, modèles et conditions.

Dans une stratégie GEO, transmettre ce relevé à l’étape 4. S’il existe déjà, commencer directement par le rapport hors ligne.
