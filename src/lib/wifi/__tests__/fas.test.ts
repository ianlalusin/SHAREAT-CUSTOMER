import { describe, it, expect } from "vitest";
import { parseFasParam, computeTok, buildAuthUrl, type FasClient } from "../fas";

const RAW =
  "clientip=10.77.1.23, clientmac=aa:bb:cc:dd:ee:ff, gatewayname=shareat-s1, hid=a1b2c3, gatewayaddress=10.77.1.1:2050, authdir=opennds_auth, originurl=http%3A%2F%2Fneverssl.com%2F";
const b64 = (s: string) => Buffer.from(s).toString("base64");

const client: FasClient = {
  clientip: "10.77.1.23",
  clientmac: "aa:bb:cc:dd:ee:ff",
  gatewayname: "shareat-s1",
  hid: "a1b2c3",
  gatewayaddress: "10.77.1.1:2050",
  authdir: "opennds_auth",
  originurl: "http://neverssl.com/",
};

describe("parseFasParam", () => {
  it("decodes all fields and URL-decodes originurl", () => {
    expect(parseFasParam(b64(RAW))).toEqual(client);
  });

  it("accepts client_hid as an alias for hid", () => {
    const aliased = RAW.replace("hid=a1b2c3", "client_hid=a1b2c3");
    expect(parseFasParam(b64(aliased))?.hid).toBe("a1b2c3");
  });

  it("returns null for empty or non-base64 input", () => {
    expect(parseFasParam("")).toBeNull();
    expect(parseFasParam("not base64 !!!")).toBeNull();
  });

  it("returns null when any field is missing", () => {
    for (const key of ["clientip", "clientmac", "gatewayname", "hid", "gatewayaddress", "originurl"]) {
      const without = RAW.split(", ").filter((p) => !p.startsWith(key + "=")).join(", ");
      expect(parseFasParam(b64(without)), key).toBeNull();
    }
  });
});

describe("computeTok", () => {
  it("is hex sha256 of hid + faskey", () => {
    expect(computeTok("a1b2c3", "s3cret")).toBe(
      "d491d5d9d73fef6b6b704383009989555ff183b34d775857f1d2d3b061143791",
    );
  });
});

describe("buildAuthUrl", () => {
  it("builds the router auth URL with tok and redir", () => {
    expect(buildAuthUrl(client, "T")).toBe(
      "http://10.77.1.1:2050/opennds_auth/?tok=T&redir=http%3A%2F%2Fneverssl.com%2F",
    );
  });

  it("allows a gateway with no port", () => {
    expect(buildAuthUrl({ ...client, gatewayaddress: "10.77.1.1" }, "T")).toMatch(/^http:\/\/10\.77\.1\.1\/opennds_auth\//);
  });

  it.each(["8.8.8.8:2050", "evil.com", "10.78.0.1", "192.168.1.1:2050", "10.77.1.1:abc", "10.77.1.256", "10.77.1.1@evil.com", "10.77.1.1:2050/x"])(
    "returns null for gatewayaddress %s",
    (gatewayaddress) => {
      expect(buildAuthUrl({ ...client, gatewayaddress }, "T")).toBeNull();
    },
  );

  it.each(["Opennds", "a/b", "../x", "opennds1", ""])("returns null for authdir %j", (authdir) => {
    expect(buildAuthUrl({ ...client, authdir }, "T")).toBeNull();
  });

  it("omits redir when originurl is not http(s)", () => {
    expect(buildAuthUrl({ ...client, originurl: "javascript:alert(1)" }, "T")).toBe(
      "http://10.77.1.1:2050/opennds_auth/?tok=T",
    );
  });
});

describe("a real openNDS 10.3.1 fas blob (captured on the TEST router)", () => {
  const real =
    "hid=297fb247ef72cd263f09c8f32ac2ededb9c026fde6798e93ec44bb9a2e93f386, clientip=10.77.1.139, clientmac=60:ff:9e:63:28:37, client_type=cpd_can, cpi_query=, gatewayname=shareat-test, gatewayurl=http%3a%2f%2fstatus.client, version=10.3.1, gatewayaddress=10.77.1.1:2050, gatewaymac=ced81f17c182, originurl=http%3a%2f%2fdetectportal.brave-http-only.com%2f, clientif=phy0-ap1, themespec=, (null)(null)(null)(null)";
  it("parses, defaulting authdir to opennds_auth", () => {
    const c = parseFasParam(Buffer.from(real).toString("base64"));
    expect(c).toMatchObject({
      gatewayname: "shareat-test",
      clientmac: "60:ff:9e:63:28:37",
      gatewayaddress: "10.77.1.1:2050",
      authdir: "opennds_auth",
      originurl: "http://detectportal.brave-http-only.com/",
    });
    expect(buildAuthUrl(c!, "T")).toBe(
      "http://10.77.1.1:2050/opennds_auth/?tok=T&redir=http%3A%2F%2Fdetectportal.brave-http-only.com%2F",
    );
  });
});
