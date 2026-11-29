cask "safari-sidekick" do
  version "0.6.0"
  sha256 "125ef75820c9615b28005f8accada622f353b4752ed5b5432ce484249e30ed52"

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
