# Home Manager module for ccusage-dashboard: a systemd user service running as
# the logged-in user, with access to that user's agent data.
self:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.ccusage-dashboard;
  package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
  extraArgs = lib.optionals (cfg.allowedHosts != [ ]) [
    "--allowed-hosts"
    (lib.concatStringsSep "," cfg.allowedHosts)
  ];
  args = lib.escapeShellArgs (
    [
      "--host"
      cfg.host
      "--port"
      (toString cfg.port)
      "--ttl-seconds"
      (toString cfg.ttlSeconds)
    ]
    ++ extraArgs
  );
in
{
  options.services.ccusage-dashboard = {
    enable = lib.mkEnableOption "ccusage usage dashboard";

    host = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = "Bind address. Keep loopback and use a reverse proxy for public access.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 11436;
      description = "Listen port.";
    };

    allowedHosts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      example = [ "dashboard.example.com" ];
      description = "Extra Host header names accepted by the server.";
    };

    ttlSeconds = lib.mkOption {
      type = lib.types.number;
      default = 60;
      description = "How long a ccusage snapshot is cached in memory.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.user.services.ccusage-dashboard = {
      Unit.Description = "ccusage usage dashboard";
      Service = {
        ExecStart = "${package}/bin/ccusage-dashboard ${args}";
        Restart = "on-failure";
        RestartSec = 2;
        Environment = [
          "CCUSAGE_TELEMETRY_DISABLED=1"
          "PYTHONDONTWRITEBYTECODE=1"
        ];
      };
      Install.WantedBy = [ "default.target" ];
    };
  };
}
