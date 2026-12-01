cask "safari-sidekick" do
  version "0.7.4"
  sha256 "fdb6bccf1988ae69b5e3e290ef5a3deb0e9e24154f36cfc3aafed12d3f89d71c"

  url "https://github.com/philipvox/safari-mcp/releases/download/v#{version}/Safari-Sidekick-#{version}.zip"
  name "Safari Sidekick"
  desc "Ask Claude to do things in Safari"
  homepage "https://philipvox.github.io/safari-mcp/"

  depends_on arch: :arm64
  depends_on macos: :ventura

  app "Safari Sidekick.app"

  zap trash: [
    "~/Library/Application Support/safari-mcp",
    "~/Library/Caches/safari-mcp",
  ]
end
