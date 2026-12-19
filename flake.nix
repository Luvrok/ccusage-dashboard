{
  description = "Localhost dashboard for ccusage token usage";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];

      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      mkPackage =
        pkgs:
        let
          appDir = pkgs.runCommand "ccusage-dashboard-static" { } ''
            mkdir -p $out
            cp ${./server.py} $out/server.py
            cp ${./index.html} $out/index.html
            cp ${./style.css} $out/style.css
            cp ${./app.js} $out/app.js
            cp ${./theme.js} $out/theme.js
            cp ${./favicon.svg} $out/favicon.svg
          '';
          package = pkgs.writeShellApplication {
            name = "ccusage-dashboard";
            runtimeInputs = [
              pkgs.python3
              pkgs.ccusage
            ];
            text = ''
              exec ${pkgs.python3}/bin/python3 ${appDir}/server.py \
                --app-dir ${appDir} \
                --ccusage ${pkgs.ccusage}/bin/ccusage \
                "$@"
            '';
          };
        in
        package.overrideAttrs (old: {
          meta = (old.meta or { }) // {
            description = "Localhost dashboard for ccusage token usage";
            license = pkgs.lib.licenses.mit;
            mainProgram = "ccusage-dashboard";
          };
        });
    in
    {
      packages = forAllSystems (
        pkgs:
        let
          pkg = mkPackage pkgs;
        in
        {
          ccusage-dashboard = pkg;
          default = pkg;
        }
      );

      apps = forAllSystems (pkgs: {
        default = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.default}/bin/ccusage-dashboard";
        };
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.python3
            pkgs.ccusage
          ];
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-rfc-style);

      nixosModules.default = import ./nix/module.nix self;
      homeManagerModules.default = import ./nix/home.nix self;
    };
}
