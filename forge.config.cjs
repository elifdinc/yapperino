module.exports = {
  packagerConfig: {
    asar: true,
    name: 'Yapperino',
    icon: './src/assets/trayTemplate',
    osxSign: {},
  },
  makers: [
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin'],
    },
    {
      name: '@electron-forge/maker-dmg',
      config: {
        name: 'Yapperino',
      },
    },
  ],
}
