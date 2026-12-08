type Base = { account: "737498657979"; region: "ap-south-1"; platformPrefix: string };
type Deployment = Base & ({ phase: "foundation" } | {
  phase: "database"; sharedRds: string; image: string;
} | {
  phase: "application";
  domain: string;
  zoneId: string;
  sharedRds: string;
  image: string;
  resendFrom: string;
});
export function deployment(stage: string | undefined, env: Record<string, string | undefined>): Deployment;
