cask "safari-sidekick" do
  version "0.7.0"
  sha256 "23df55c1d29b62a795df3ed6f2b4145e782895ff8f6afa7a0b12bc728c479e3b"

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
