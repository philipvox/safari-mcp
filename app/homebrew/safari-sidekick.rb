cask "safari-sidekick" do
  version "0.6.0"
  sha256 ""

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
