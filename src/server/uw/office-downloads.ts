// Pinned TDF mirrorlist SHA-256 and npm lockfile SHA-512. Sign the complete
// versioned catalog, including targets and URLs, before distributing it.
import {verify} from 'node:crypto';
const catalog={
  "office": "26.8.3",
  "kit": "0.1.5",
  "items": {
    "linux-arm64": {
      "url": "https://download.documentfoundation.org/libreoffice/stable/26.8.3/deb/aarch64/LibreOffice_26.8.3_Linux_aarch64_deb.tar.gz",
      "size": 209602603,
      "hash": "N4oHZuSoFaWpb7dHPzRtBy4j48woYGvcjNb4NM+qFNs="
    },
    "linux-x64": {
      "url": "https://download.documentfoundation.org/libreoffice/stable/26.8.3/deb/x86_64/LibreOffice_26.8.3_Linux_x86-64_deb.tar.gz",
      "size": 221377373,
      "hash": "5801OOhYGP+d2btlOGdp/eknARJCqs5aFEmJ9AANyr8="
    },
    "darwin-arm64": {
      "url": "https://download.documentfoundation.org/libreoffice/stable/26.8.3/mac/aarch64/LibreOffice_26.8.3_MacOS_aarch64.dmg",
      "size": 300731117,
      "hash": "ZlJKI1ASOrff1Ix2vobz6ONx+y4qy2Bs0Oc06apFVFQ="
    },
    "darwin-x64": {
      "url": "https://download.documentfoundation.org/libreoffice/stable/26.8.3/mac/x86_64/LibreOffice_26.8.3_MacOS_x86-64.dmg",
      "size": 309964250,
      "hash": "udAGGvb0R8KqOoZqEad9ZuVv4bfL1wIEQq3nqSo6b2s="
    },
    "win32-arm64": {
      "url": "https://download.documentfoundation.org/libreoffice/stable/26.8.3/win/aarch64/LibreOffice_26.8.3_Win_aarch64.msi",
      "size": 362065920,
      "hash": "juLvgcpBA9PusGyp9O8LXLuDNX0h0UpEn3Z7+ykYMVg="
    },
    "win32-x64": {
      "url": "https://download.documentfoundation.org/libreoffice/stable/26.8.3/win/x86_64/LibreOffice_26.8.3_Win_x86-64.msi",
      "size": 376311808,
      "hash": "DmkYwnPqu9u9gA7g2su/EwoUwTwuTOyGGwbdWeAVv5Q="
    },
    "kit-darwin-arm64": {
      "url": "https://registry.npmjs.org/@deepseek-ai/libreoffice-kit-darwin-arm64/-/libreoffice-kit-darwin-arm64-0.1.5.tgz",
      "size": 0,
      "hash": "SjeXmyaTevEq2TxK7reb1rhCrQZ4QOXmXt/qEwfQD5Fx3odU0ILx2uiXN+nphSCQ95LFCzrElHGgv2c7a824yg==",
      "unpacked": 153160461
    },
    "kit-darwin-x64": {
      "url": "https://registry.npmjs.org/@deepseek-ai/libreoffice-kit-darwin-x64/-/libreoffice-kit-darwin-x64-0.1.5.tgz",
      "size": 0,
      "hash": "vuz2tTpH1Edk75+DISwg/TXdQ3BNSNSHoVnWVqxqbGMgrrK9trLOw2+0X7mjT1naGO00Zc1qkyQ4if3kx5XjqQ==",
      "unpacked": 162997417
    },
    "kit-wasm": {
      "url": "https://registry.npmjs.org/@deepseek-ai/libreoffice-kit-wasm/-/libreoffice-kit-wasm-0.1.5.tgz",
      "size": 0,
      "hash": "V+pu5xJsKhVD4AU1xbFlMWY91svK9ZIC2JsNOph9kWp/arF/KQcuytt76bcbozJqPbE8o0n04lyh0m3QW5RYSA==",
      "unpacked": 152357942
    },
    "kit-win32-arm64": {
      "url": "https://registry.npmjs.org/@deepseek-ai/libreoffice-kit-win32-arm64/-/libreoffice-kit-win32-arm64-0.1.5.tgz",
      "size": 0,
      "hash": "Av3aFfNLaVxfffu0JXP5mqfmsCU3gQtlUH9UD+zdXl8ON06ukVAmu7LqNyuKAz/68WoOMTQ+YBlVQukgDRKd/A==",
      "unpacked": 180006237
    },
    "kit-win32-x64": {
      "url": "https://registry.npmjs.org/@deepseek-ai/libreoffice-kit-win32-x64/-/libreoffice-kit-win32-x64-0.1.5.tgz",
      "size": 0,
      "hash": "uKuDGZdofxuW4iRmUh8b3+XWU28JeOCYMTAONzo7tEHIq00DV2cARcgUYiTP7gUH49tH4A/RyPMOVEBzK7qjjw==",
      "unpacked": 190868740
    }
  }
};
const key=`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA+ppTPnMwOHPZOvw4RdE1YUwLtGicd0IPCrUhSljmP/U=
-----END PUBLIC KEY-----
`;
const signature='lVowLN+aBXIFt7AwfZv7846NNiGxRw9sao6YAwnbr7vOcPhxfU8NAFkRs1GvxmcVcc0Ba8oUbqaGgKf28AbABg==';
export function officeCatalog(){
 if(!verify(null,Buffer.from(JSON.stringify(catalog)),key,Buffer.from(signature,'base64')))throw Error('Office 组件目录签名无效');
 return catalog;
}
