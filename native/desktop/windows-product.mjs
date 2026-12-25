const products = {
  development: {
    name: 'Cloustra Development',
    title: '云舱 Cloustra·开发版',
    identifier: 'Cloustra.Development',
    appUserModelId: 'local.cloustra.desktop.development',
    port: 4327,
  },
  stable: {
    name: 'Cloustra',
    title: 'Cloustra',
    identifier: 'Cloustra.Desktop',
    appUserModelId: 'local.cloustra.desktop.stable',
    port: 4317,
  },
};

export function windowsProduct(channel) {
  if (!Object.hasOwn(products, channel)) throw Error('Unknown Windows release channel');
  return products[channel];
}
