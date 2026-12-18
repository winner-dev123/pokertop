import { type DynamicModule, Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "./config/config.js";
import { Database } from "./db/database.js";
import { AdminController } from "./admin/admin.controller.js";
import { AdminService } from "./admin/admin.service.js";
import { StaffGuard, StaffService } from "./admin/staff.js";
import { AccountsController, DevOutboxController } from "./accounts/accounts.controller.js";
import { AccountsService } from "./accounts/accounts.service.js";
import { Mailer } from "./mail/mailer.js";
import { AuthController } from "./auth/auth.controller.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthService } from "./auth/auth.service.js";
import { AvatarController } from "./avatar/avatar.controller.js";
import { EvenbeterSessionController } from "./evenbeter/session.controller.js";
import { EvenbeterSessionService } from "./evenbeter/session.service.js";
import { SeamlessWalletController } from "./evenbeter/seamless-wallet.controller.js";
import { SeamlessWalletService } from "./evenbeter/seamless-wallet.service.js";
import { HealthController } from "./health/health.controller.js";
import { PairingController, PairingService } from "./pairing/pairing.service.js";
import { PlayersService } from "./players/players.service.js";
import { ResponsibleGamingController } from "./responsible-gaming/responsible-gaming.controller.js";
import { ResponsibleGamingService } from "./responsible-gaming/responsible-gaming.service.js";
import { RealtimeHub } from "./realtime/realtime.hub.js";
import { RoomsController, RoomsService } from "./rooms/rooms.service.js";
import { WalletController } from "./wallet/wallet.controller.js";
import { ReconciliationService } from "./wallet/reconciliation.service.js";
import { WalletService } from "./wallet/wallet.service.js";

/**
 * Modular monolith. Boundaries that matter for failure isolation:
 *  - wallet/ + evenbeter/seamless-*: money. No dependency on realtime/avatar.
 *  - realtime/, pairing/, avatar/: presentation. No dependency on wallet.
 */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController, AuthController, AccountsController, DevOutboxController, WalletController, SeamlessWalletController,
        EvenbeterSessionController, AvatarController, RoomsController, PairingController, ResponsibleGamingController,
        AdminController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        Database, AuthService, AuthGuard, PlayersService, WalletService, SeamlessWalletService,
        EvenbeterSessionService, RoomsService, PairingService, RealtimeHub, ResponsibleGamingService,
        ReconciliationService, AccountsService, Mailer, AdminService, StaffService, StaffGuard,
      ],
    };
  }
}
