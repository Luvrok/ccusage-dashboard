# NixOS module for ccusage-dashboard. The service runs as `user` so it can
# read that user's agent data (~/.local/share/opencode, ~/.pi/agent, etc.).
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

    user = lib.mkOption {
      type = lib.types.str;
      default = "root";
      description = ''
        User the service runs as. Set this to the account whose agent data
        should be read; root usually has no OpenCode/pi usage.
      '';
    };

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
    systemd.services.ccusage-dashboard = {
      description = "ccusage usage dashboard";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      serviceConfig = {
        ExecStart = "${package}/bin/ccusage-dashboard ${args}";
        User = cfg.user;
        Restart = "on-failure";
        RestartSec = 2;
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        Environment = [
          "CCUSAGE_TELEMETRY_DISABLED=1"
          "PYTHONDONTWRITEBYTECODE=1"
        ];
      };
    };
  };
}
