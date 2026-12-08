// Couleurs de l'icône Android et de l'écran de lancement, tirées de docs/design/tokens.json
// (specs techniques 11.1), et version du build ; le reste de la configuration est dans app.json.
const tokens = require('./src/theme/tokens.cjs');

// En livraison, la version est celle du tag (`APP_VERSION`, « v0.1.0 ») : EF-5.7.
const tagged = (process.env.APP_VERSION ?? '').replace(/^v/, '');

module.exports = ({ config }) => ({
  ...config,
  version: tagged || config.version,
  backgroundColor: tokens.colors.light.ground,
  android: {
    ...config.android,
    adaptiveIcon: { ...config.android.adaptiveIcon, backgroundColor: tokens.colors.light.ground },
  },
});
