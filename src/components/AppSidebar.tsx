import { ArrowLeft } from "lucide-react";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar,
} from "@/components/ui/sidebar";
import { NavLink } from "@/components/NavLink";
import { useAcesso } from "@/hooks/useAcesso";
import { HUB_URL } from "@/lib/config";
import { itensVisiveis } from "@/lib/menu";

export function AppSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const acesso = useAcesso();
  const itens = itensVisiveis(acesso);

  return (
    <Sidebar collapsible="icon">
      <SidebarContent>
        <SidebarGroup>
          {!collapsed && <SidebarGroupLabel>Conciliador</SidebarGroupLabel>}
          <SidebarGroupContent>
            <nav aria-label="Menu principal">
              <SidebarMenu>
                {itens.map((item) => {
                  const Icon = item.icone;
                  return (
                    <SidebarMenuItem key={item.rota}>
                      <SidebarMenuButton asChild tooltip={item.titulo}>
                        <NavLink
                          to={item.rota}
                          end={item.rota === "/"}
                          className="w-full flex items-center gap-2 hover:bg-sidebar-accent/50"
                          activeClassName="bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          {!collapsed && <span className="truncate">{item.titulo}</span>}
                        </NavLink>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      {HUB_URL && (
        <SidebarFooter className="border-t">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Voltar ao HUB">
                <a href={HUB_URL} className="flex items-center gap-2">
                  <ArrowLeft className="h-4 w-4 shrink-0" />
                  {!collapsed && <span>Voltar ao HUB</span>}
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      )}
    </Sidebar>
  );
}
