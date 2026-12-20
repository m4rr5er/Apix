import type { AgentAvatar } from "../company";
import { PortraitImage } from "./RoomPortrait";
import apixAppIcon from "../assets/apix-app-icon.png";

// The reply identity header: ordinary sessions show the Apix desktop app icon
// + "Apix"; when the session is bound to a digital employee, both the avatar
// and display name switch to that employee.
export interface AgentIdentity {
  name: string;
  avatar?: AgentAvatar | null;
}

export function AgentIdentityHead({ identity }: { identity?: AgentIdentity | null }) {
  return (
    <div className="apix-agent-head">
      {identity ? (
        <>
          <span className="apix-agent-mark is-employee" aria-hidden="true">
            <PortraitImage avatar={identity.avatar ?? null} name={identity.name} />
          </span>
          <span className="apix-agent-name">{identity.name}</span>
        </>
      ) : (
        <>
          <span className="apix-agent-mark is-apix" aria-hidden="true">
            <img src={apixAppIcon} alt="" draggable={false} />
          </span>
          <span className="apix-agent-name">Apix</span>
        </>
      )}
    </div>
  );
}
