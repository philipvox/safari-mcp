cask "safari-sidekick" do
  version "0.7.1"
  sha256 "358edfc43c21aea6808ba2d759681e852f7be8551b3026b0e75a68a85bc7d6fe"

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
