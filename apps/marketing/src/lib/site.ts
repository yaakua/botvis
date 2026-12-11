import { RELEASE_VERSION } from "./releases";

export const SITE_URL = "https://botvis.dev";
export const GITHUB_REPOSITORY_URL = "https://github.com/yaakua/botvis";
export const LICENSE_URL = `${GITHUB_REPOSITORY_URL}/blob/main/LICENSE`;

export const SOFTWARE_APPLICATION_STRUCTURED_DATA = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Botvis",
  description:
    "A local-first, Bot-first multi-agent project control plane and native desktop workspace for coding agents.",
  applicationCategory: "DeveloperApplication",
  operatingSystem: ["macOS", "Windows 10", "Windows 11", "Linux"],
  softwareVersion: RELEASE_VERSION,
  url: `${SITE_URL}/`,
  downloadUrl: `${SITE_URL}/download/`,
  image: `${SITE_URL}/icon.png`,
  license: LICENSE_URL,
  // SoftwareApplication has no codeRepository; its source code is the repository.
  isBasedOn: {
    "@type": "SoftwareSourceCode",
    codeRepository: GITHUB_REPOSITORY_URL,
    license: LICENSE_URL,
  },
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
    availability: "https://schema.org/InStock",
    url: `${SITE_URL}/download/`,
  },
  publisher: {
    "@type": "Organization",
    name: "Botvis",
    url: `${SITE_URL}/`,
  },
} as const;
