import { useState, useEffect } from "react";
import { useGame } from "../GameContext";
import { getImageUrl } from "../utils";
import ComparisonSlider from "./ComparisonSlider";
import { useSound } from "../hooks/useSound";

export default function Voting() {
  const {
    role, playerName, activeSubmission, timeRemaining,
    userRating, hasRatedActive, votingResults,
    submissionsList, currentSubIndex,
    handlePlayerRate, handleAdminShowNextSubmission, handleAdminShowLeaderboard,
    startTimer, voteTimeLimit, targetImageUrl, handleSendEmoji,
  } = useGame();

  const { playPop } = useSound();

  const handleRateClick = (num) => {
    playPop();
    handlePlayerRate(num);
  };

  const SLIDESHOW_INTERVAL_MS = 5000;

  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);
  const [isSlideshowPlaying, setIsSlideshowPlaying] = useState(false);

  // Slide index is derived from the clock rather than counted, so throttled
  // background tabs catch up instead of drifting behind the server's schedule.
  useEffect(() => {
    setCurrentSlideIndex(0);
    const history = activeSubmission?.history;
    if (!history || history.length <= 1) {
      setIsSlideshowPlaying(false);
      return;
    }
    setIsSlideshowPlaying(true);

    const startMs = activeSubmission.client_received_at || Date.now();
    const lastIndex = history.length - 1;
    const interval = setInterval(() => {
      const idx = Math.min(Math.floor((Date.now() - startMs) / SLIDESHOW_INTERVAL_MS), lastIndex);
      setCurrentSlideIndex(idx);
      if (idx >= lastIndex) {
        clearInterval(interval);
        setIsSlideshowPlaying(false);
        // Legacy fallback: without a server deadline the vote timer starts here
        if (!activeSubmission.voting_ends_at) {
          startTimer(voteTimeLimit);
        }
      }
    }, 250);

    return () => clearInterval(interval);
  }, [activeSubmission, startTimer, voteTimeLimit]);

  if (!activeSubmission) return null;

  const displayImage = isSlideshowPlaying && activeSubmission?.history 
    ? activeSubmission.history[currentSlideIndex]?.image_url 
    : activeSubmission.image_url;

  const displayPrompt = isSlideshowPlaying && activeSubmission?.history 
    ? activeSubmission.history[currentSlideIndex]?.prompt 
    : activeSubmission.prompt;

  return (
    <div className="glass-panel voting-panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3>Rating Submissions</h3>
        <div className="glass-panel" style={{ 
          padding: "10px 18px", 
          border: "1px solid var(--accent)", 
          color: "var(--accent)", 
          fontSize: "1.3rem", 
          fontWeight: "800",
          width: "120px",
          textAlign: "center",
          fontVariantNumeric: "tabular-nums"
        }}>
          {isSlideshowPlaying && activeSubmission?.history 
            ? `🎬 ${currentSlideIndex + 1}/${activeSubmission.history.length}` 
            : `⏱ ${timeRemaining}s`}
        </div>
      </div>

      {isSlideshowPlaying && activeSubmission?.history && (
        <div style={{ textAlign: "center", marginBottom: "10px" }}>
          <span style={{ 
            background: "rgba(95, 169, 180, 0.15)", 
            color: "var(--primary)", 
            padding: "4px 12px", 
            borderRadius: "20px", 
            fontSize: "0.8rem", 
            fontWeight: "700",
            letterSpacing: "0.05em",
            textTransform: "uppercase",
            border: "1px solid rgba(95, 169, 180, 0.3)"
          }}>
            Attempt {currentSlideIndex + 1} of {activeSubmission.history.length}
          </span>
        </div>
      )}

      <div className="voting-image-container">
        {isSlideshowPlaying ? (
          <img src={getImageUrl(displayImage)} alt="Submission" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
        ) : (
          <ComparisonSlider targetUrl={targetImageUrl} submissionUrl={activeSubmission.image_url} />
        )}
      </div>

      <div style={{ textAlign: "center" }}>
        <p style={{ fontSize: "0.9rem", color: "var(--text-secondary)", marginBottom: "5px" }}>
          {isSlideshowPlaying ? "Attempt Prompt:" : "Final Player Prompt:"}
        </p>
        <p style={{ fontStyle: "italic", fontSize: "1.1rem", marginBottom: "20px" }}>"{displayPrompt}"</p>
      </div>

      {isSlideshowPlaying && (
        <div style={{ textAlign: "center", marginBottom: "20px" }}>
          <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginBottom: "10px" }}>Tap to React!</p>
          <div className="emoji-bar">
            {["🔥", "😂", "🎨", "🤯", "💀"].map((emoji) => (
              <button
                key={emoji}
                className="emoji-btn"
                onClick={() => handleSendEmoji(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}

      {role === "player" ? (
        <div style={{ background: "rgba(255,255,255,0.02)", padding: "25px", borderRadius: "var(--radius-md)", border: "var(--border-glass)", display: "flex", flexDirection: "column", gap: "20px" }}>
          {votingResults ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px", alignItems: "center" }}>
              <h4 style={{ color: "var(--secondary)", fontSize: "1.3rem", fontWeight: "bold" }}>Rating complete!</h4>
              <span>Gemini Similarity Rating: <strong style={{ color: "var(--success)" }}>{votingResults.gemini_score}/7</strong></span>
              <span>Average Final Score: <strong style={{ color: "var(--primary)" }}>{votingResults.average_score.toFixed(1)}/7</strong></span>
            </div>
          ) : isSlideshowPlaying ? (
            <div style={{ textAlign: "center", padding: "15px 0", color: "var(--text-secondary)" }}>
              <h4 style={{ color: "var(--secondary)", marginBottom: "8px" }}>Reviewing Attempts...</h4>
              <p style={{ fontSize: "0.9rem" }}>
                Voting will open as soon as the slideshow reaches the final image.
              </p>
            </div>
          ) : playerName === activeSubmission.player_name ? (
            <div style={{ textAlign: "center", padding: "10px 0" }}>
              <h4 style={{ color: "var(--secondary)", marginBottom: "10px" }}>This is your submission!</h4>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.95rem" }}>
                You cannot rate your own submission. Gemini is rating it on your behalf.
              </p>
            </div>
          ) : (
            <>
              <h4 style={{ textAlign: "center", marginBottom: "5px" }}>Rate similarity to target image (1-7)</h4>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: "600", fontSize: "0.85rem", color: "var(--text-secondary)", padding: "0 5px" }}>
                <span>1 (Terrible)</span>
                <span>7 (Perfect)</span>
              </div>
              <div className="rating-buttons-container">
                {[1, 2, 3, 4, 5, 6, 7].map((num) => (
                  <button
                    key={num}
                    type="button"
                    className={`btn rating-button ${userRating === num ? "rating-button-bounce" : ""}`}
                    disabled={timeRemaining <= 0}
                    onClick={() => handleRateClick(num)}
                    style={{
                      background: userRating === num ? "var(--success)" : "rgba(255,255,255,0.05)",
                      border: userRating === num ? "2px solid var(--success)" : "1px solid rgba(255,255,255,0.1)",
                      color: userRating === num ? "#050308" : "var(--text-primary)",
                      cursor: timeRemaining <= 0 ? "not-allowed" : "pointer",
                      opacity: timeRemaining <= 0 && userRating !== num ? 0.4 : 1,
                      transform: userRating === num ? "scale(1.05)" : "none",
                    }}
                  >
                    {num}
                  </button>
                ))}
              </div>
              {hasRatedActive && (
                <p style={{ color: "var(--success)", fontSize: "0.85rem", textAlign: "center", marginTop: "10px" }}>
                  Your rating of {userRating} has been submitted. You can change your vote before the timer ends.
                </p>
              )}
            </>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "20px", alignItems: "center" }}>
          {!votingResults ? (
            <>
              <p className="pulse-slow" style={{ color: "var(--secondary)" }}>
                {isSlideshowPlaying ? "Reviewing attempts..." : "Voting in progress..."}
              </p>
              <p style={{ fontSize: "0.9rem", color: "var(--text-muted)" }}>Gemini is automatically rating the submission similarity.</p>
            </>
          ) : (
            <div className="glass-panel score-summary-panel">
              <div>
                <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem" }}>Gemini Score</p>
                <h2 style={{ color: "var(--success)", fontSize: "3rem" }}>{votingResults.gemini_score}/7</h2>
              </div>
              <div>
                <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem" }}>Final Average Score</p>
                <h2 style={{ color: "var(--primary)", fontSize: "3rem" }}>{votingResults.average_score.toFixed(1)}/7</h2>
              </div>
              <div style={{ gridColumn: "1 / -1", borderTop: "1px solid rgba(255,255,255,0.05)", paddingTop: "10px" }}>
                {currentSubIndex < submissionsList.length ? (
                  <button className="btn btn-primary" onClick={handleAdminShowNextSubmission}>
                    Present Next Submission ({submissionsList.length - currentSubIndex} remaining)
                  </button>
                ) : (
                  <button className="btn btn-primary" onClick={handleAdminShowLeaderboard}>
                    Show Leaderboard Standings
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
