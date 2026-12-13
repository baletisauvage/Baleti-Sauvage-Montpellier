# Environnement de test isolé

Utiliser uniquement en local : `npx --yes wrangler@3.90.0 dev --local --config wrangler.test.jsonc --persist-to .wrangler/test-state`.

Ne pas utiliser `--remote` ni `deploy` avec cette configuration. Ne pas copier les secrets de production, ni charger un fichier `.dev.vars` ou `.env` contenant ces secrets. Utiliser un répertoire de travail propre, des données fictives et des identifiants de test. La base locale est distincte de la base D1 distante, même si la configuration référence la base distante de test.

Attention : worker/config.js cible encore le dépôt GitHub de production et sa branche main. Ne fournir aucun GITHUB_TOKEN tant que les écritures GitHub ne sont pas isolées. Ne fournir aucune clé B2 de production ni clé Resend. Les tests de stockage doivent utiliser des simulations ou un bucket distinct avec une clé limitée à ce bucket. Ne pas utiliser les interfaces HTML de production pour des essais d'écriture : vérifier d'abord leur URL API.

Ce fichier ne constitue ni une sauvegarde ni une preuve de restauration. Aucun déploiement distant de test n'est autorisé par cette procédure.
