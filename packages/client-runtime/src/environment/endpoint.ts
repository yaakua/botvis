export * from "@t3tools/shared/advertisedEndpoint";

export const environmentEndpointUrl = (httpBaseUrl: string, pathname: string): string => {
  const url = new URL(httpBaseUrl);
  const basePath = url.pathname.replace(/\/+$/, "");
  const suffixPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  url.pathname = `${basePath}${suffixPath}` || "/";
  url.search = "";
  url.hash = "";
  return url.toString();
};
