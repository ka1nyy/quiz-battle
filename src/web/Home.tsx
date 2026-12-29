import { type FormEvent, useEffect, useState } from "react";
import type { HomeData } from "../protocol";
import { NameField, useName } from "./NameField";

export function Home() {
  const { name, setName, rememberName } = useName();
  const [home, setHome] = useState<HomeData | null>(null);
  const [topic, setTopic] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/home")
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((data: HomeData) => {
        setHome(data);
        setTopic(data.topics[0]?.id ?? "");
      })
      .catch(() => setError("Could not load the topics. Reload the page to try again."));
  }, []);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    rememberName();
    try {
      const response = await fetch("/api/duels", {
        method: "POST",
        body: JSON.stringify({ topic, name }),
      });
      if (!response.ok) return setError(`Could not create the duel: ${await response.text()}.`);
      const { id } = await response.json();
      location.assign(`/duel/${id}`);
    } catch {
      setError("No connection to the server.");
    }
  }

  return (
    <main className="home">
      <header>
        <h1>Quiz Battle</h1>
        <p>Pick a topic, send the link to a friend, and answer five questions faster.</p>
      </header>

      <form className="card" onSubmit={create}>
        <NameField name={name} onChange={setName} />
        <fieldset className="topics">
          <legend>Topic</legend>
          {home?.topics.map((each) => (
            <label key={each.id} className="topic">
              <input
                type="radio"
                name="topic"
                checked={topic === each.id}
                onChange={() => setTopic(each.id)}
              />
              <strong>{each.title}</strong>
              <span>{each.description}</span>
            </label>
          ))}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={!topic}>
          Create a duel
        </button>
      </form>

      {home && home.leaders.length > 0 && (
        <section className="card">
          <h2>Best of the last 30 days</h2>
          <table>
            <thead>
              <tr>
                <th>Player</th>
                <th>Wins</th>
                <th>Duels</th>
                <th>Points</th>
              </tr>
            </thead>
            <tbody>
              {home.leaders.map((leader, place) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: names repeat, and the place is what a row stands for
                <tr key={place}>
                  <td>{leader.name}</td>
                  <td>{leader.wins}</td>
                  <td>{leader.duels}</td>
                  <td>{leader.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
